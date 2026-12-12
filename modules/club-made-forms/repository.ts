import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { getPrisma } from "@/lib/prisma";
import { formatPersonName } from "@/lib/person-name";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { clampLinkDays, clubFormEmailDelivery, viewerAuditFields, type ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import type { ClubFormOutingRecipientLimit } from "@/modules/rate-limit/service";
import { loadBranding } from "@/modules/system-admin/branding";
import type { Branding } from "@/modules/system-admin/branding-domain";
import { madeFormsLeaderOnly, type MadeFormsViewer } from "@/modules/club-made-forms/access";
import {
  MADE_FORM_MAX_SEND,
  madeFormAnswerRows,
  madeFormFeeSummary,
  madeFormLinkState,
  madeFormPaymentCounts,
  madeFormPaymentState,
  MADE_FORM_CHILD_TYPES,
  madeFormRecipientEmail,
  madeFormTotals,
  parseMadeFormInput,
  readStoredMadeForm,
  type MadeFormInput,
  type MadeFormLinkState,
  type MadeFormSendOutcome,
} from "@/modules/club-made-forms/domain";
import { reconcileStaleClubAttempts } from "@/modules/club-payments/charge-reconcile";
import { chargeRefundState } from "@/modules/club-payments/charge-domain";
import { CLUB_MADE_FORM_LINK_TEMPLATE_KEY, clubMadeFormLinkEmailContent } from "@/modules/club-made-forms/link-email";

/**
 * Club-made forms (#2098), the director's side. Every function takes the resolved viewer and checks it again with
 * `madeFormsLeaderOnly`: only the club's own director or deputy on their own account gets in. Conference staff,
 * system administrators, Area Coordinators and staff acting as the director are refused; another club's form is
 * "not found". Audit rows hold counts and ids only: never a question, an answer or an address.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const NOT_FOUND = () => new ClubFormError("MADE_FORM_NOT_FOUND", "That form could not be found.");

/** A draft belongs to the year it is first sent in, so one started in August sends to the new year's roster. */
const effectiveClubYear = (row: { status: string; clubYear: string }, now: Date) => (row.status === "DRAFT" ? clubYearFor(now) : row.clubYear);

const formSelect = { id: true, organizationId: true, clubYear: true, name: true, note: true, questions: true, fee: true, status: true, closedAt: true, createdAt: true } as const;

async function findForm(organizationId: string, formId: string) {
  // The club is part of the lookup, so another club's form is never found.
  const row = await getPrisma().clubMadeForm.findFirst({ where: { id: formId, organizationId }, select: formSelect });
  const parsed = row ? readStoredMadeForm(row) : null;
  if (!row || !parsed) throw NOT_FOUND();
  return { row, form: parsed };
}

async function activeClub(organizationId: string) {
  const club = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { type: true, isActive: true, name: true } });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new ClubFormError("CLUB_NOT_FOUND", "That club could not be found.");
  return club;
}

export async function createMadeForm(viewer: ClubFormsViewer, organizationId: string, rawInput: unknown, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  const input = parseMadeFormInput(rawInput);
  await activeClub(organizationId);
  return getPrisma().$transaction(async (tx) => {
    const form = await tx.clubMadeForm.create({
      data: { organizationId, clubYear: clubYearFor(now), name: input.name, note: input.note, questions: input.questions, ...(input.fee ? { fee: input.fee } : {}), createdByAccountId: leader.actor.accountId },
      select: { id: true },
    });
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_MADE_FORM_CREATED",
      entityType: "ClubMadeForm",
      entityId: form.id,
      summary: "Created a club-made form.",
      metadata: { ...who.metadata, organizationId, questionCount: input.questions.length, hasFee: input.fee !== null },
    }, tx);
    return { formId: form.id };
  });
}

/** Saves a draft. Once a form has been sent its questions are locked. */
export async function updateMadeForm(viewer: ClubFormsViewer, organizationId: string, formId: string, rawInput: unknown) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  const input = parseMadeFormInput(rawInput);
  return getPrisma().$transaction(async (tx) => {
    const updated = await tx.clubMadeForm.updateMany({
      where: { id: formId, organizationId, status: "DRAFT" },
      data: { name: input.name, note: input.note, questions: input.questions, fee: input.fee ?? Prisma.DbNull },
    });
    if (updated.count === 0) {
      const exists = await tx.clubMadeForm.findFirst({ where: { id: formId, organizationId }, select: { id: true } });
      if (!exists) throw NOT_FOUND();
      throw new ClubFormError("MADE_FORM_LOCKED", "This form has been sent, so its questions can't be changed.");
    }
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_MADE_FORM_UPDATED",
      entityType: "ClubMadeForm",
      entityId: formId,
      summary: "Saved a club-made form draft.",
      metadata: { ...who.metadata, organizationId, questionCount: input.questions.length, hasFee: input.fee !== null },
    }, tx);
    return { formId };
  });
}

/**
 * Deletes a form nobody has answered (#2146): a draft, or a sent or closed form with no replies. A form with a reply
 * stays (close it instead), since replies are the club's records. Every link of the form is locked first, and a
 * parent's submit spends its link with a guarded update on the same row, so a reply racing this delete either lands
 * first (and the delete is refused) or finds its link gone and is rolled back. Link emails still waiting to go out are
 * cancelled; one already sent points at a link that no longer exists.
 */
export async function deleteMadeFormDraft(viewer: ClubFormsViewer, organizationId: string, formId: string) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  return getPrisma().$transaction(async (tx) => {
    const form = await tx.clubMadeForm.findFirst({ where: { id: formId, organizationId }, select: { id: true, status: true } });
    if (!form) throw NOT_FOUND();
    // The form's row first (NO KEY UPDATE: a send waits on it, but a parent's reply, which only needs a key lock on the
    // form, doesn't), then every link. A send takes the form's row first too, so the two never cross.
    await tx.$queryRaw`SELECT "id" FROM "ClubMadeForm" WHERE "id" = ${form.id} FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "ClubMadeFormLink" WHERE "formId" = ${form.id} FOR UPDATE`;
    const answered = await tx.clubMadeFormReply.findFirst({ where: { formId: form.id }, select: { id: true } });
    const spent = await tx.clubMadeFormLink.findFirst({ where: { formId: form.id, status: "USED" }, select: { id: true } });
    if (answered || spent) {
      throw new ClubFormError("MADE_FORM_LOCKED", "Someone has already answered this form, so it can't be deleted. Close it instead.");
    }
    const links = await tx.clubMadeFormLink.findMany({ where: { formId: form.id }, select: { messageId: true } });
    const messageIds = links.flatMap((link) => (link.messageId ? [link.messageId] : []));
    if (messageIds.length > 0) {
      await tx.messageOutbox.updateMany({ where: { id: { in: messageIds }, status: "PENDING" }, data: { status: "CANCELLED", lastError: "The form was deleted before this was sent." } });
    }
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: form.status === "DRAFT" && links.length === 0 ? "CLUB_MADE_FORM_DRAFT_DELETED" : "CLUB_MADE_FORM_DELETED",
      entityType: "ClubMadeForm",
      entityId: form.id,
      summary: form.status === "DRAFT" && links.length === 0 ? "Deleted a club-made form draft." : "Deleted a club-made form nobody had answered.",
      // Counts only: no recipient and no form text.
      metadata: { ...who.metadata, organizationId, withdrawnLinks: links.length },
    }, tx);
    await tx.clubMadeForm.delete({ where: { id: form.id } });
    return { formId };
  });
}

/** A draft's content for the builder. */
export async function getMadeFormForEdit(viewer: ClubFormsViewer, organizationId: string, formId: string) {
  madeFormsLeaderOnly(viewer, organizationId);
  const { row, form } = await findForm(organizationId, formId);
  return { id: row.id, status: row.status, form };
}

export type MadeFormCounts = Record<MadeFormLinkState, number>;

/** Per member, the link that counts: an answered one, else the newest. */
function latestPerMember<T extends { rosterMemberId: string | null; status: "OPEN" | "USED" | "REVOKED"; createdAt: Date }>(links: T[]) {
  const byMember = new Map<string, T>();
  for (const link of links) {
    if (!link.rosterMemberId) continue;
    const held = byMember.get(link.rosterMemberId);
    if (!held || (held.status !== "USED" && (link.status === "USED" || link.createdAt > held.createdAt))) byMember.set(link.rosterMemberId, link);
  }
  return [...byMember.values()];
}

/** The club's own forms, newest first, with how many families answered, are waiting or have an expired link. No answers. */
export async function listMadeForms(viewer: ClubFormsViewer, organizationId: string, now = new Date()) {
  madeFormsLeaderOnly(viewer, organizationId);
  const rows = await getPrisma().clubMadeForm.findMany({
    where: { organizationId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { ...formSelect, links: { select: { rosterMemberId: true, status: true, expiresAt: true, createdAt: true } } },
  });
  return rows.flatMap((row) => {
    const form = readStoredMadeForm(row);
    if (!form) return [];
    const counts: MadeFormCounts = { ANSWERED: 0, WAITING: 0, EXPIRED: 0 };
    for (const link of latestPerMember(row.links)) counts[madeFormLinkState(link, now)] += 1;
    return [{ id: row.id, name: row.name, clubYear: effectiveClubYear(row, now), status: row.status, questionCount: form.questions.length, counts, createdAt: row.createdAt.toISOString() }];
  });
}

export type MadeFormListRow = Awaited<ReturnType<typeof listMadeForms>>[number];

/** The answers page's data: who was sent the form, how each is doing, each reply and the totals. Director and deputy only. */
export async function getMadeFormTracking(viewer: ClubFormsViewer, organizationId: string, formId: string, now = new Date()) {
  madeFormsLeaderOnly(viewer, organizationId);
  return loadMadeFormTracking(organizationId, formId, now);
}

/**
 * The answers page's data with NO viewer check. Only `getMadeFormTracking` (the club's director or deputy) and the help
 * access reader in `help-access.ts` (after it has checked a live grant on the server) may call it.
 */
export async function loadMadeFormTracking(organizationId: string, formId: string, now: Date) {
  const { row, form } = await findForm(organizationId, formId);
  const prisma = getPrisma();
  const [links, replies] = await Promise.all([
    prisma.clubMadeFormLink.findMany({
      where: { formId: row.id, organizationId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, messageId: true, rosterMemberId: true, status: true, expiresAt: true, usedAt: true, revokedAt: true, createdAt: true,
        rosterMember: { select: { person: { select: { firstName: true, lastName: true } } } },
      },
    }),
    prisma.clubMadeFormReply.findMany({
      where: { formId: row.id, organizationId },
      select: { id: true, linkId: true, answers: true, submittedAt: true, paidAt: true, feeCents: true },
    }),
  ]);
  // How each reply was paid (#2100): the club's charge for it, found by BOTH the reply and this club, so another club's
  // charge can never count here whatever its link says.
  const charges = replies.length === 0
    ? []
    : await prisma.clubCharge.findMany({
      where: { organizationId, sourceKind: "FORM_REPLY", formReplyId: { in: replies.map((reply) => reply.id) } },
      select: { formReplyId: true, status: true, amountCents: true, payerPaysCardFee: true, paidCents: true, refundedCents: true },
    });
  const chargeByReply = new Map(charges.flatMap((charge) => (charge.formReplyId ? [[charge.formReplyId, charge] as const] : [])));
  const messageIds = links.flatMap((link) => (link.messageId ? [link.messageId] : []));
  const messages = messageIds.length === 0
    ? []
    : await prisma.messageOutbox.findMany({ where: { id: { in: messageIds } }, select: { id: true, status: true, providerDeliveryStatus: true } });
  const delivery = new Map(messages.map((message) => [message.id, clubFormEmailDelivery(message)]));
  const replyByLink = new Map(replies.map((reply) => [reply.linkId, reply]));
  const members = latestPerMember(links).map((link) => {
    const reply = replyByLink.get(link.id);
    const answers = reply && typeof reply.answers === "object" && reply.answers !== null && !Array.isArray(reply.answers) ? reply.answers as Record<string, unknown> : {};
    return {
      memberId: link.rosterMemberId as string,
      linkId: link.id,
      name: link.rosterMember?.person ? formatPersonName(link.rosterMember.person) : "Removed from the roster",
      state: madeFormLinkState(link, now),
      sentAt: link.createdAt.toISOString(),
      expiresAt: link.expiresAt.toISOString(),
      withdrawnAt: link.status === "REVOKED" ? (link.revokedAt ?? link.createdAt).toISOString() : null,
      answeredAt: reply?.submittedAt.toISOString() ?? null,
      delivery: link.messageId ? delivery.get(link.messageId) ?? "UNKNOWN" : "UNKNOWN",
      /** Whether the link can still be withdrawn: open and not past its date. */
      canRevoke: link.status === "OPEN" && link.expiresAt > now,
      reply: reply ? paymentFor(reply, chargeByReply.get(reply.id) ?? null, madeFormAnswerRows(form.questions, answers)) : null,
    };
  }).sort((left, right) => left.name.localeCompare(right.name, "en-US"));
  const counts: MadeFormCounts = { ANSWERED: 0, WAITING: 0, EXPIRED: 0 };
  for (const member of members) counts[member.state] += 1;
  return {
    id: row.id,
    status: row.status,
    clubYear: effectiveClubYear(row, now),
    name: form.name,
    note: form.note,
    questions: form.questions,
    fee: form.fee,
    feeSummary: madeFormFeeSummary(form.fee),
    members,
    counts,
    totals: madeFormTotals(form.questions, replies.map((reply) => (typeof reply.answers === "object" && reply.answers !== null && !Array.isArray(reply.answers) ? reply.answers as Record<string, unknown> : {}))),
  };
}

function paymentFor(
  reply: { id: string; paidAt: Date | null; feeCents: number | null },
  charge: { status: "OPEN" | "PAID" | "CANCELLED"; amountCents: number; payerPaysCardFee: boolean; paidCents: number | null; refundedCents: number } | null,
  rows: ReturnType<typeof madeFormAnswerRows>,
) {
  const payment = madeFormPaymentState(reply, charge ? { status: charge.status, refundState: chargeRefundState(charge) } : null);
  return {
    id: reply.id,
    /** Whether the money counts as in, by card or by hand. A tick on a form with no fee reads the same as before fees. */
    paid: madeFormPaymentCounts(payment),
    payment,
    /** What the family owed (#2100), null on a form with no fee. */
    feeCents: reply.feeCents ?? null,
    paidAt: reply.paidAt?.toISOString() ?? null,
    rows,
  };
}

export type MadeFormTracking = Awaited<ReturnType<typeof loadMadeFormTracking>>;

/**
 * Ticks or unticks Paid on one reply, by hand. The reply must belong to this club's form. A reply already paid by card is not
 * changed by a tick (the money is in the club's account; a refund is made in the club's own payment account, #2095). Ticking
 * Paid by hand on a reply whose card charge is still open cancels that charge, so the family can't pay twice; that is refused
 * while a card payment is being confirmed. Clearing the tick opens a charge that tick closed again (without a pay link).
 */
export async function setMadeFormReplyPaid(viewer: ClubFormsViewer, organizationId: string, formId: string, replyId: string, paid: boolean, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  // A card payment that was accepted but never confirmed is settled first, so a stale attempt can't block the tick.
  const owner = await getPrisma().clubCharge.findFirst({ where: { formReplyId: replyId, organizationId }, select: { id: true } });
  if (owner) await reconcileStaleClubAttempts({ chargeId: owner.id }, { now });
  return getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "formReplyId" = ${replyId} AND "organizationId" = ${organizationId} FOR UPDATE`;
    const charge = await tx.clubCharge.findFirst({ where: { formReplyId: replyId, organizationId }, select: { id: true, status: true } });
    if (charge?.status === "PAID") {
      throw new ClubFormError("MADE_FORM_LOCKED", "This was paid by card, so Paid can't be changed here. A refund is made in your club's payment account.");
    }
    let cancelledCharge = false;
    let reopenedCharge = false;
    if (paid && charge?.status === "OPEN") {
      const active = await tx.clubCardPaymentAttempt.findFirst({ where: { chargeId: charge.id, activeChargeKey: { not: null } }, select: { id: true } });
      if (active) throw new ClubFormError("MADE_FORM_LOCKED", "A card payment for this is being confirmed. Try again in a few minutes.");
      await tx.clubCharge.update({ where: { id: charge.id }, data: { status: "CANCELLED", cancelledAt: now, payTokenHash: null, updatedByAccountId: leader.actor.accountId }, select: { id: true } });
      cancelledCharge = true;
    }
    // The reply must be this club's, on this form. A miss throws, which also undoes a charge cancelled just above.
    const updated = await tx.clubMadeFormReply.updateMany({
      where: { id: replyId, formId, organizationId },
      data: paid
        ? { paidAt: now, paidByAccountId: leader.actor.accountId, ...(cancelledCharge ? { cardClosedByTickAt: now } : {}) }
        : { paidAt: null, paidByAccountId: null },
    });
    if (updated.count === 0) throw new ClubFormError("MADE_FORM_NOT_FOUND", "That reply could not be found.");
    if (!paid && charge?.status === "CANCELLED") {
      // Only a charge this tick closed is opened again, and only if no card payment was ever taken on it. It comes back with no
      // pay link; the director makes a new one from Charges.
      const closedByTick = await tx.clubMadeFormReply.updateMany({ where: { id: replyId, formId, organizationId, cardClosedByTickAt: { not: null } }, data: { cardClosedByTickAt: null } });
      if (closedByTick.count > 0) {
        const reopened = await tx.clubCharge.updateMany({
          // Money that arrived after the charge was cancelled is recorded on the attempt, not the charge, so an attempt that
          // succeeded or is still being confirmed also keeps the charge closed. Clearing the tick still clears the tick.
          where: { id: charge.id, organizationId, status: "CANCELLED", paidAt: null, paidCents: null, cardAttempts: { none: { OR: [{ status: "SUCCEEDED" }, { activeChargeKey: { not: null } }] } } },
          data: { status: "OPEN", cancelledAt: null, payTokenHash: null, updatedByAccountId: leader.actor.accountId },
        });
        reopenedCharge = reopened.count > 0;
      }
    }
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: paid ? "CLUB_MADE_FORM_REPLY_MARKED_PAID" : "CLUB_MADE_FORM_REPLY_MARKED_UNPAID",
      entityType: "ClubMadeFormReply",
      entityId: replyId,
      summary: paid ? "Ticked Paid on a club-made form reply." : "Cleared Paid on a club-made form reply.",
      metadata: { ...who.metadata, organizationId, formId, ...(cancelledCharge ? { cancelledChargeId: charge?.id } : {}), ...(reopenedCharge ? { reopenedChargeId: charge?.id } : {}) },
    }, tx);
    return { paid, reopened: reopenedCharge };
  });
}

/** Closes a form: no more sends, and every link still open stops working. Replies already in stay. */
export async function closeMadeForm(viewer: ClubFormsViewer, organizationId: string, formId: string, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  return getPrisma().$transaction(async (tx) => {
    const form = await tx.clubMadeForm.findFirst({ where: { id: formId, organizationId }, select: { id: true, status: true } });
    if (!form) throw NOT_FOUND();
    if (form.status === "CLOSED") return { closedLinks: 0 };
    await tx.clubMadeForm.update({ where: { id: form.id }, data: { status: "CLOSED", closedAt: now } });
    const closed = await tx.clubMadeFormLink.updateMany({ where: { formId: form.id, status: "OPEN" }, data: { status: "REVOKED", revokedAt: now } });
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_MADE_FORM_CLOSED",
      entityType: "ClubMadeForm",
      entityId: form.id,
      summary: "Closed a club-made form.",
      metadata: { ...who.metadata, organizationId, withdrawnLinks: closed.count },
    }, tx);
    return { closedLinks: closed.count };
  });
}

/** Withdraws one family's open link. Another club's link is "not found". */
export async function revokeMadeFormLink(viewer: ClubFormsViewer, organizationId: string, formId: string, linkId: string, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  return getPrisma().$transaction(async (tx) => {
    const link = await tx.clubMadeFormLink.findFirst({ where: { id: linkId, formId, organizationId }, select: { id: true } });
    if (!link) throw new ClubFormError("LINK_NOT_FOUND", "That link could not be found.");
    const revoked = await tx.clubMadeFormLink.updateMany({ where: { id: link.id, status: "OPEN" }, data: { status: "REVOKED", revokedAt: now } });
    if (revoked.count === 0) throw new ClubFormError("LINK_UNAVAILABLE", "That link was already answered or withdrawn.");
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_MADE_FORM_LINK_REVOKED",
      entityType: "ClubMadeFormLink",
      entityId: link.id,
      summary: "Withdrew a private link to a club-made form.",
      metadata: { ...who.metadata, organizationId, formId },
    }, tx);
  });
}

/**
 * A director or deputy deletes one family's answer to a club-made form, and the family's link with it, so the family can be
 * sent the form again. Refused when the family paid by card (the money is in the club's account and a refund is made there),
 * or while a card payment is being confirmed. An unpaid card charge for the answer is cancelled. The audit row says who,
 * which form and whether it was marked paid, never the answers or the name.
 */
export async function deleteMadeFormReply(viewer: ClubFormsViewer, organizationId: string, formId: string, replyId: string, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  const owner = await getPrisma().clubCharge.findFirst({ where: { formReplyId: replyId, organizationId }, select: { id: true } });
  if (owner) await reconcileStaleClubAttempts({ chargeId: owner.id }, { now });
  return getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "formReplyId" = ${replyId} AND "organizationId" = ${organizationId} FOR UPDATE`;
    const reply = await tx.clubMadeFormReply.findFirst({
      where: { id: replyId, formId, organizationId },
      select: { id: true, linkId: true, paidAt: true, feeCents: true },
    });
    if (!reply) throw new ClubFormError("MADE_FORM_NOT_FOUND", "That reply could not be found.");
    const charge = await tx.clubCharge.findFirst({ where: { formReplyId: reply.id, organizationId }, select: { id: true, status: true } });
    if (charge?.status === "PAID") {
      throw new ClubFormError("MADE_FORM_LOCKED", "This was paid by card, so it can't be deleted here. A refund is made in your club's payment account.");
    }
    if (charge) {
      const active = await tx.clubCardPaymentAttempt.findFirst({ where: { chargeId: charge.id, OR: [{ activeChargeKey: { not: null } }, { status: "SUCCEEDED" }] }, select: { id: true } });
      if (active) throw new ClubFormError("MADE_FORM_LOCKED", "A card payment for this is being confirmed. Try again in a few minutes.");
      if (charge.status === "OPEN") {
        await tx.clubCharge.update({ where: { id: charge.id }, data: { status: "CANCELLED", cancelledAt: now, payTokenHash: null, updatedByAccountId: leader.actor.accountId }, select: { id: true } });
      }
    }
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_MADE_FORM_REPLY_DELETED",
      entityType: "ClubMadeFormReply",
      entityId: reply.id,
      summary: "Deleted a family's answer to a club-made form.",
      metadata: { ...who.metadata, organizationId, formId, markedPaid: reply.paidAt !== null, hadFee: reply.feeCents !== null },
    }, tx);
    // The link goes with it (the reply is deleted with its link), so the family can be sent the form again.
    await tx.clubMadeFormLink.delete({ where: { id: reply.linkId } });
  });
}

// ---------------------------------------------------------------------------
// Sending

export const sendMadeFormSchema = z.object({
  memberIds: z.array(z.string().trim().min(1).max(80)).min(1, "Choose at least one member.").max(MADE_FORM_MAX_SEND, `Choose ${MADE_FORM_MAX_SEND} members or fewer at a time.`),
  /** Send again to a member who has a link already (a lost email or an expired link). */
  resend: z.boolean().default(false),
  expiresInDays: z.number().int("Links must last a whole number of days.").min(1, "Links must last 1 to 30 days.").max(30, "Links must last 1 to 30 days.").optional(),
}).strict();

export type MadeFormSendResult = { memberId: string; name: string; outcome: MadeFormSendOutcome };

type LinkInput = { organizationId: string; formId: string; recipientEmail: string; rosterMemberId: string; resend: boolean; expiresInDays?: number };

async function createMadeFormLink(leader: MadeFormsViewer, input: LinkInput, branding: Branding, now: Date) {
  if (!isAccountEmailConfigured()) {
    throw new ClubFormError("EMAIL_NOT_CONFIGURED", "Email isn't set up on this server, so a link can't be sent yet. Ask a system administrator at the conference office.");
  }
  const prisma = getPrisma();
  const club = await activeClub(input.organizationId);
  const { row, form } = await findForm(input.organizationId, input.formId);
  if (row.status === "CLOSED") throw new ClubFormError("MADE_FORM_CLOSED", "This form is closed, so it can't be sent.");
  // The same refusal rules as on save, so a form saved before a rule was added still can't go out.
  parseMadeFormInput(form);
  const member = await prisma.clubRosterMember.findFirst({
    where: { id: input.rosterMemberId, organizationId: input.organizationId, status: "ACTIVE" },
    select: { id: true, person: { select: { firstName: true, lastName: true } } },
  });
  if (!member) throw new ClubFormError("MEMBER_NOT_FOUND", "That person isn't on your club's roster.");
  const clubYear = effectiveClubYear(row, now);
  const days = clampLinkDays(input.expiresInDays);
  const expiresAt = new Date(now.getTime() + days * DAY_MS);
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  const sender = getAccountEmailSender(branding);
  const content = clubMadeFormLinkEmailContent({
    clubName: club.name,
    formName: form.name,
    productName: branding.productName,
    days,
    expiresOn: formatInConferenceTime(expiresAt, { month: "long", day: "numeric", year: "numeric" }),
    personName: member.person ? formatPersonName(member.person) : "",
  });

  return prisma.$transaction(async (tx) => {
    // One send per member at a time: a double click queues up behind the first and then sees its link.
    // The form's row is held (shared) for the send, so a delete (#2146) waits for it or has already gone.
    await tx.$queryRaw`SELECT "id" FROM "ClubMadeForm" WHERE "id" = ${row.id} FOR SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "ClubRosterMember" WHERE "id" = ${input.rosterMemberId} FOR UPDATE`;
    const current = await tx.clubMadeForm.findFirst({ where: { id: row.id, organizationId: input.organizationId }, select: { status: true } });
    if (!current) throw NOT_FOUND();
    if (current.status === "CLOSED") throw new ClubFormError("MADE_FORM_CLOSED", "This form is closed, so it can't be sent.");
    const held = await tx.clubMadeFormLink.findMany({ where: { formId: row.id, rosterMemberId: input.rosterMemberId }, select: { status: true, expiresAt: true } });
    if (held.some((existing) => existing.status === "USED")) throw new ClubFormError("MADE_FORM_ALREADY_ANSWERED", "This family has already answered this form.");
    const live = held.filter((existing) => existing.status === "OPEN" && existing.expiresAt > now);
    if (live.length > 0 && !input.resend) throw new ClubFormError("MADE_FORM_ALREADY_SENT", "This family already has this form to answer. Use Resend to send it again.");
    await tx.clubMadeFormLink.updateMany({ where: { formId: row.id, rosterMemberId: input.rosterMemberId, status: "OPEN" }, data: { status: "REVOKED", revokedAt: now } });
    // The first send locks the questions.
    await tx.clubMadeForm.updateMany({ where: { id: row.id, status: "DRAFT" }, data: { status: "OPEN", clubYear } });
    const link = await tx.clubMadeFormLink.create({
      data: {
        formId: row.id,
        organizationId: input.organizationId,
        clubYear,
        rosterMemberId: input.rosterMemberId,
        recipientEmail,
        expiresAt,
        createdByAccountId: leader.actor.accountId,
      },
      select: { id: true },
    });
    const message = await tx.messageOutbox.create({
      data: {
        eventId: null,
        templateKey: CLUB_MADE_FORM_LINK_TEMPLATE_KEY,
        recipientKind: "ACCOUNT",
        recipientEmail,
        recipientName: null,
        senderNameSnapshot: sender.name,
        senderEmailSnapshot: sender.address,
        replyToEmailSnapshot: sender.replyTo,
        subjectSnapshot: content.subject,
        bodyTextSnapshot: content.bodyText,
        metadata: { trigger: "CLUB_MADE_FORM_LINK", accountEmail: true, realDelivery: true, clubMadeFormLinkId: link.id },
        idempotencyKey: `club-made-form-link:${link.id}`,
        correlationId: randomUUID(),
        status: "PENDING",
      },
      select: { id: true },
    });
    await tx.clubMadeFormLink.update({ where: { id: link.id }, data: { messageId: message.id } });
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_MADE_FORM_LINK_CREATED",
      entityType: "ClubMadeFormLink",
      entityId: link.id,
      summary: "Sent a private link to fill in a club-made form.",
      // No address, no token and no form text.
      metadata: { ...who.metadata, organizationId: input.organizationId, formId: row.id, expiresAt: expiresAt.toISOString() },
    }, tx);
    return { linkId: link.id, messageId: message.id };
  });
}

/**
 * Sends each chosen member their own private link: one email to one address, never a list. For a child the address is
 * the first parent or guardian with a valid email, else the first emergency contact with one; for an adult it is their own
 * email (see `madeFormRecipientEmail`). A member with no email is listed and skipped. A member who already
 * answered is left alone; one with a live link is skipped unless this is a resend. Outcomes name members, never an address.
 * `allowRecipient` lets the route apply its per-address rate limit.
 */
export async function sendMadeForm(
  viewer: ClubFormsViewer,
  organizationId: string,
  formId: string,
  rawInput: unknown,
  options: { allowRecipient?: (email: string, familySize: number) => Promise<ClubFormOutingRecipientLimit> } = {},
  now = new Date(),
) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  const input = sendMadeFormSchema.parse(rawInput);
  const { row, form } = await findForm(organizationId, formId);
  if (row.status === "CLOSED") throw new ClubFormError("MADE_FORM_CLOSED", "This form is closed, so it can't be sent.");
  parseMadeFormInput(form);
  const prisma = getPrisma();
  const memberIds = [...new Set(input.memberIds)];
  const members = await prisma.clubRosterMember.findMany({
    where: { id: { in: memberIds }, organizationId, status: "ACTIVE", clubYear: effectiveClubYear(row, now) },
    select: {
      id: true,
      attendeeType: true,
      contact: { select: { email: true } },
      person: { select: { firstName: true, lastName: true, normalizedEmail: true } },
      parents: { orderBy: { position: "asc" }, select: { email: true } },
      guardians: { orderBy: { position: "asc" }, select: { email: true } },
    },
  });
  const known = new Map(members.map((member) => [member.id, member]));
  const existing = await prisma.clubMadeFormLink.findMany({ where: { formId: row.id, rosterMemberId: { in: memberIds } }, select: { rosterMemberId: true, status: true, expiresAt: true } });
  const messageIds: string[] = [];
  const results: MadeFormSendResult[] = [];
  const pending: Array<{ memberId: string; name: string; email: string }> = [];
  for (const memberId of memberIds) {
    const member = known.get(memberId);
    if (!member) {
      results.push({ memberId, name: "", outcome: "NOT_FOUND" });
      continue;
    }
    const name = member.person ? formatPersonName(member.person) : "";
    const done = (outcome: MadeFormSendOutcome) => results.push({ memberId, name, outcome });
    if (!member.person) {
      done("NOT_ELIGIBLE");
      continue;
    }
    const links = existing.filter((link) => link.rosterMemberId === memberId);
    if (links.some((link) => link.status === "USED")) {
      done("ALREADY_ANSWERED");
      continue;
    }
    if (links.some((link) => link.status === "OPEN" && link.expiresAt > now) && !input.resend) {
      done("ALREADY_SENT");
      continue;
    }
    const email = madeFormRecipientEmail(member);
    if (!email) {
      done(MADE_FORM_CHILD_TYPES.has(member.attendeeType) ? "NO_PARENT_EMAIL" : "NO_EMAIL");
      continue;
    }
    pending.push({ memberId, name, email });
  }
  // A family is one address: charged once per send, however many children share it.
  const families = new Map<string, typeof pending>();
  for (const entry of pending) families.set(entry.email, [...(families.get(entry.email) ?? []), entry]);
  const branding = await loadBranding(prisma);
  for (const [email, children] of families) {
    const limit = options.allowRecipient ? await options.allowRecipient(email, children.length) : null;
    for (const { memberId, name } of children) {
      const done = (outcome: MadeFormSendOutcome) => results.push({ memberId, name, outcome });
      if (limit && !limit.allowed) {
        done(limit.reason === "CLUB_DAY" ? "CLUB_LIMIT" : "RATE_LIMITED");
        continue;
      }
      try {
        const created = await createMadeFormLink(leader, { organizationId, formId: row.id, recipientEmail: email, rosterMemberId: memberId, resend: input.resend, ...(input.expiresInDays ? { expiresInDays: input.expiresInDays } : {}) }, branding, now);
        messageIds.push(created.messageId);
        done("SENT");
      } catch (error) {
        if (error instanceof ClubFormError && (error.code === "MADE_FORM_ALREADY_SENT" || error.code === "MADE_FORM_ALREADY_ANSWERED")) {
          done(error.code === "MADE_FORM_ALREADY_ANSWERED" ? "ALREADY_ANSWERED" : "ALREADY_SENT");
          continue;
        }
        // A closed or missing form, or email not set up, stops the whole send; any other problem is that member's alone.
        if (error instanceof ClubFormError && ["MADE_FORM_CLOSED", "MADE_FORM_NOT_FOUND", "EMAIL_NOT_CONFIGURED", "FORBIDDEN", "VALIDATION_FAILED"].includes(error.code)) throw error;
        done("FAILED");
      }
    }
  }
  results.sort((left, right) => memberIds.indexOf(left.memberId) - memberIds.indexOf(right.memberId));
  return { results, messageIds, sent: results.filter((result) => result.outcome === "SENT").length };
}

/** Active members on this year's roster with no link for this form yet. Whether an email is on the roster is a yes or no; the address never leaves. */
export async function listMadeFormRosterChoices(viewer: ClubFormsViewer, organizationId: string, formId: string) {
  madeFormsLeaderOnly(viewer, organizationId);
  const { row } = await findForm(organizationId, formId);
  const prisma = getPrisma();
  const [members, sent] = await Promise.all([
    prisma.clubRosterMember.findMany({
      where: { organizationId, clubYear: effectiveClubYear(row, new Date()), status: "ACTIVE", personId: { not: null } },
      select: { id: true, attendeeType: true, contact: { select: { email: true } }, person: { select: { firstName: true, lastName: true, normalizedEmail: true } }, parents: { orderBy: { position: "asc" }, select: { email: true } }, guardians: { orderBy: { position: "asc" }, select: { email: true } } },
    }),
    prisma.clubMadeFormLink.findMany({ where: { formId: row.id }, select: { rosterMemberId: true } }),
  ]);
  const sentIds = new Set(sent.flatMap((link) => (link.rosterMemberId ? [link.rosterMemberId] : [])));
  return members
    .filter((member) => member.person && !sentIds.has(member.id))
    .map((member) => ({ id: member.id, name: formatPersonName(member.person!), adult: !MADE_FORM_CHILD_TYPES.has(member.attendeeType), hasEmail: madeFormRecipientEmail(member) !== null }))
    .sort((left, right) => left.name.localeCompare(right.name, "en-US"));
}

export type { MadeFormInput };

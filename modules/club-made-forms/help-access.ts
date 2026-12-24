import "server-only";

import { z } from "zod";
import { getPrisma } from "@/lib/prisma";
import { isUnionCopy } from "@/modules/access/union-copy";
import { writeAuditLog } from "@/modules/audit/audit-service";
import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { coordinatorMinistriesForAccount } from "@/modules/organizations/area-coordinators";
import { madeFormHelperId, madeFormsLeaderOnly, type MadeFormHelper } from "@/modules/club-made-forms/access";
import {
  HELP_ACCESS_DEFAULT_DAYS,
  HELP_ACCESS_MAX_DAYS,
  HELP_AUDIT_ACTIONS,
  HELP_AUDIT_ACTION_LIST,
  helpAccessEnd,
  helpAuditActionText,
  helpGrantState,
  madeFormCsv,
  type HelpAuditAction,
  type HelpGrantState,
  type MadeFormHelperKind,
} from "@/modules/club-made-forms/help-domain";
import { loadMadeFormTracking } from "@/modules/club-made-forms/repository";

/**
 * Help access for club-made forms (#2099). A club's director or deputy may ask for help with ONE form's answers by naming
 * ONE person: an Area Coordinator of the club's ministry, or a named conference staff member. The grant lasts a set number
 * of days (1 to 30) or until the club removes it. Every read by a helper checks a live grant against the server's clock,
 * so a grant that has ended or been removed is refused on that very request, whatever the page showed. A helper sees only
 * the forms named in their own grants. Grants, removals, each helper view and each CSV download are written to the audit
 * log with ids only, never an answer, a question or an address; the club reads that log for its own form.
 */

const NOT_FOUND = () => new ClubFormError("MADE_FORM_NOT_FOUND", "That form could not be found.");
const live = (now: Date) => ({ revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });

export const grantHelpSchema = z.object({
  helperKind: z.enum(["AREA_COORDINATOR", "STAFF"]),
  helperId: z.string().trim().min(1, "Choose a person.").max(80),
  /** Whole days, 1 to 30; null means until the club removes it. Left out, it is 14. */
  days: z.number().int("Choose a whole number of days.").min(1, `Choose 1 to ${HELP_ACCESS_MAX_DAYS} days.`).max(HELP_ACCESS_MAX_DAYS, `Choose 1 to ${HELP_ACCESS_MAX_DAYS} days.`).nullable().default(HELP_ACCESS_DEFAULT_DAYS),
}).strict();

// ---------------------------------------------------------------------------
// Who can be asked

async function formOfClub(organizationId: string, formId: string) {
  const form = await getPrisma().clubMadeForm.findFirst({ where: { id: formId, organizationId }, select: { id: true, status: true, name: true } });
  if (!form) throw NOT_FOUND();
  return form;
}

/** Coordinators whose active grant covers this club's ministry. */
async function eligibleCoordinators(organizationId: string, now: Date) {
  const prisma = getPrisma();
  const club = await prisma.organization.findFirst({ where: { id: organizationId, ...areaClubWhere(["PATHFINDER", "ADVENTURER"]) }, select: { clubKind: true } });
  if (!club) return [];
  const grants = await prisma.areaCoordinatorGrant.findMany({
    where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], ministries: { has: club.clubKind } },
    select: { attendeeAccountId: true },
    take: 200,
  });
  if (grants.length === 0) return [];
  const accounts = await prisma.attendeeAccount.findMany({ where: { id: { in: grants.map((grant) => grant.attendeeAccountId) } }, select: { id: true, displayName: true } });
  return accounts.map((account) => ({ id: account.id, name: account.displayName })).sort((left, right) => left.name.localeCompare(right.name, "en-US"));
}

/** Staff accounts that are active and not switched off. */
/**
 * Conference staff a club can ask: an active, enabled login that holds a conference-level club role (a system
 * administrator or a Clubs Administrator). Event-only staff, such as check-in or read-only accounts, are not offered.
 */
const staffWhere = async () => ({
  accountStatus: "ACTIVE" as const,
  AND: [
    { OR: [{ credential: null }, { credential: { disabledAt: null } }] },
    {
      OR: [
        { globalRole: "SYSTEM_ADMIN" as const },
        { clubsAdministratorGrant: { is: { revokedAt: null } } },
        // A union copy's Union Admin works as a Clubs Administrator (#2365).
        ...((await isUnionCopy()) ? [{ unionAdministratorGrant: { is: { revokedAt: null } } }] : []),
      ],
    },
  ],
});

async function eligibleStaff() {
  const users = await getPrisma().user.findMany({ where: await staffWhere(), orderBy: { displayName: "asc" }, take: 300, select: { id: true, displayName: true, jobTitle: true } });
  return users.map((user) => ({ id: user.id, name: user.displayName, jobTitle: user.jobTitle }));
}

async function helperEligible(kind: MadeFormHelperKind, helperId: string, organizationId: string, now: Date): Promise<boolean> {
  const prisma = getPrisma();
  if (kind === "STAFF") return Boolean(await prisma.user.findFirst({ where: { id: helperId, ...(await staffWhere()) }, select: { id: true } }));
  const kinds = await coordinatorMinistriesForAccount(helperId, now);
  if (kinds.length === 0) return false;
  return Boolean(await prisma.organization.findFirst({ where: { id: organizationId, ...areaClubWhere(kinds) }, select: { id: true } }));
}

// ---------------------------------------------------------------------------
// Audit

type Actor = { kind: "CLUB_LEADER"; accountId: string } | { kind: "HELPER"; helper: MadeFormHelper };

function actorFields(actor: Actor) {
  if (actor.kind === "CLUB_LEADER") return { metadata: { byKind: "CLUB_LEADER", byAccountId: actor.accountId } };
  const { helper } = actor;
  return helper.kind === "STAFF"
    ? { actorUserId: helper.userId, metadata: { byKind: "STAFF", byUserId: helper.userId } }
    : { metadata: { byKind: "AREA_COORDINATOR", byAccountId: helper.accountId } };
}

async function audit(
  action: HelpAuditAction,
  summary: string,
  actor: Actor,
  ids: { organizationId: string; formId: string; grantId?: string; helperKind?: MadeFormHelperKind; helperId?: string; rows?: number },
  client?: Parameters<typeof writeAuditLog>[1],
) {
  const who = actorFields(actor);
  // Ids and counts only: never an answer, a question, a name or an address.
  await writeAuditLog({ actorUserId: who.actorUserId, action, entityType: "ClubMadeForm", entityId: ids.formId, summary, metadata: { ...who.metadata, ...ids } }, client);
}

// ---------------------------------------------------------------------------
// The club's side: give, remove, see

/** Gives one person read access to one sent form. One person at a time: remove the current helper first. */
export async function grantMadeFormHelp(viewer: ClubFormsViewer, organizationId: string, formId: string, rawInput: unknown, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  const input = grantHelpSchema.parse(rawInput);
  const form = await formOfClub(organizationId, formId);
  if (form.status === "DRAFT") throw new ClubFormError("MADE_FORM_LOCKED", "Send the form first. There are no answers to share yet.");
  if (!(await helperEligible(input.helperKind, input.helperId, organizationId, now))) {
    throw new ClubFormError("MADE_FORM_HELPER_NOT_ELIGIBLE", input.helperKind === "AREA_COORDINATOR" ? "Choose one of your club's Area Coordinators." : "Choose a conference staff member.");
  }
  const expiresAt = helpAccessEnd(now, input.days);
  return getPrisma().$transaction(async (tx) => {
    // One grant at a time: a second request queues behind the first and then sees it.
    await tx.$queryRaw`SELECT "id" FROM "ClubMadeForm" WHERE "id" = ${form.id} FOR UPDATE`;
    const held = await tx.clubMadeFormHelpGrant.findFirst({ where: { formId: form.id, organizationId, ...live(now) }, select: { id: true } });
    if (held) throw new ClubFormError("MADE_FORM_HELP_EXISTS", "This form is already shared with someone. Remove that access first.");
    const grant = await tx.clubMadeFormHelpGrant.create({
      data: { formId: form.id, organizationId, helperKind: input.helperKind, helperId: input.helperId, grantedByAccountId: leader.actor.accountId, expiresAt },
      select: { id: true },
    });
    await audit(HELP_AUDIT_ACTIONS.GRANTED, "Gave a person read access to a club-made form.", { kind: "CLUB_LEADER", accountId: leader.actor.accountId }, {
      organizationId, formId: form.id, grantId: grant.id, helperKind: input.helperKind, helperId: input.helperId,
    }, tx);
    return { grantId: grant.id, expiresAt: expiresAt?.toISOString() ?? null };
  });
}

/** Removes a helper's access at once (also works on one that has run out, to clear it from the list). */
export async function removeMadeFormHelp(viewer: ClubFormsViewer, organizationId: string, formId: string, grantId: string, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  return getPrisma().$transaction(async (tx) => {
    const grant = await tx.clubMadeFormHelpGrant.findFirst({ where: { id: grantId, formId, organizationId, revokedAt: null }, select: { id: true, helperKind: true, helperId: true } });
    const removed = grant ? await tx.clubMadeFormHelpGrant.updateMany({ where: { id: grant.id, revokedAt: null }, data: { revokedAt: now, revokedByAccountId: leader.actor.accountId } }) : { count: 0 };
    if (!grant || removed.count === 0) throw new ClubFormError("MADE_FORM_HELP_NOT_FOUND", "That access was not found. It may already be removed.");
    await audit(HELP_AUDIT_ACTIONS.REMOVED, "Removed a person's read access to a club-made form.", { kind: "CLUB_LEADER", accountId: leader.actor.accountId }, {
      organizationId, formId, grantId: grant.id, helperKind: grant.helperKind, helperId: grant.helperId,
    }, tx);
    return { grantId: grant.id };
  });
}

export type MadeFormHelpGrantRow = { id: string; helperKind: MadeFormHelperKind; name: string; state: HelpGrantState; expiresAt: string | null; givenAt: string; removedAt: string | null };
export type MadeFormHelpLogRow = { id: string; at: string; what: string; who: string; helper: string | null };

/** Who the club may ask, who has access now, and the log of what they did. No answers. */
export async function getMadeFormHelpPanel(viewer: ClubFormsViewer, organizationId: string, formId: string, now = new Date()) {
  madeFormsLeaderOnly(viewer, organizationId);
  const form = await formOfClub(organizationId, formId);
  const prisma = getPrisma();
  const [grantRows, logRows, coordinators, staff] = await Promise.all([
    prisma.clubMadeFormHelpGrant.findMany({ where: { formId: form.id, organizationId }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, helperKind: true, helperId: true, expiresAt: true, revokedAt: true, createdAt: true } }),
    prisma.auditLog.findMany({ where: { entityType: "ClubMadeForm", entityId: form.id, action: { in: [...HELP_AUDIT_ACTION_LIST] } }, orderBy: { createdAt: "desc" }, take: 200, select: { id: true, action: true, createdAt: true, metadata: true } }),
    form.status === "DRAFT" ? [] : eligibleCoordinators(organizationId, now),
    form.status === "DRAFT" ? [] : eligibleStaff(),
  ]);
  const meta = (value: unknown) => (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {});
  const str = (value: unknown) => (typeof value === "string" ? value : null);
  const logMeta = logRows.map((row) => ({ row, meta: meta(row.metadata) }));
  const accountIds = new Set<string>();
  const userIds = new Set<string>();
  for (const grant of grantRows) (grant.helperKind === "STAFF" ? userIds : accountIds).add(grant.helperId);
  for (const { meta: m } of logMeta) {
    const byAccount = str(m.byAccountId); if (byAccount) accountIds.add(byAccount);
    const byUser = str(m.byUserId); if (byUser) userIds.add(byUser);
    const helperId = str(m.helperId);
    if (helperId) (m.helperKind === "STAFF" ? userIds : accountIds).add(helperId);
  }
  const [accounts, users] = await Promise.all([
    accountIds.size ? prisma.attendeeAccount.findMany({ where: { id: { in: [...accountIds] } }, select: { id: true, displayName: true } }) : [],
    userIds.size ? prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, displayName: true } }) : [],
  ]);
  const accountName = new Map(accounts.map((account) => [account.id, account.displayName]));
  const userName = new Map(users.map((user) => [user.id, user.displayName]));
  const nameOf = (kind: unknown, id: string | null) => (id ? ((kind === "STAFF" ? userName : accountName).get(id) ?? "Removed account") : null);

  const grants: MadeFormHelpGrantRow[] = grantRows.map((grant) => ({
    id: grant.id,
    helperKind: grant.helperKind,
    name: nameOf(grant.helperKind, grant.helperId) ?? "Removed account",
    state: helpGrantState(grant, now),
    expiresAt: grant.expiresAt?.toISOString() ?? null,
    givenAt: grant.createdAt.toISOString(),
    removedAt: grant.revokedAt?.toISOString() ?? null,
  }));
  const log: MadeFormHelpLogRow[] = logMeta.map(({ row, meta: m }) => {
    const byId = str(m.byKind === "STAFF" ? m.byUserId : m.byAccountId);
    return {
      id: row.id,
      at: row.createdAt.toISOString(),
      what: helpAuditActionText[row.action as HelpAuditAction] ?? row.action,
      who: nameOf(m.byKind, byId) ?? "Someone",
      // For a grant or removal, the person it names; a helper's own view or download has none.
      helper: row.action === HELP_AUDIT_ACTIONS.GRANTED || row.action === HELP_AUDIT_ACTIONS.REMOVED ? nameOf(m.helperKind, str(m.helperId)) : null,
    };
  });
  return {
    formId: form.id,
    canGive: form.status !== "DRAFT",
    hasActive: grants.some((grant) => grant.state === "ACTIVE"),
    grants,
    log,
    coordinators,
    staff,
    defaultDays: HELP_ACCESS_DEFAULT_DAYS,
    maxDays: HELP_ACCESS_MAX_DAYS,
  };
}

export type MadeFormHelpPanel = Awaited<ReturnType<typeof getMadeFormHelpPanel>>;

// ---------------------------------------------------------------------------
// The helper's side

/** The helper's live grant for one form, re-checked now against the server's clock; anything else is "not found". */
async function liveGrantFor(helper: MadeFormHelper, formId: string, now: Date) {
  const grant = await getPrisma().clubMadeFormHelpGrant.findFirst({
    where: { formId, helperKind: helper.kind, helperId: madeFormHelperId(helper), ...live(now) },
    orderBy: { createdAt: "desc" },
    select: { id: true, organizationId: true, expiresAt: true },
  });
  // The person must still be who the club asked for: an Area Coordinator whose ministry still covers the club, or active staff.
  if (!grant || !(await helperEligible(helper.kind, madeFormHelperId(helper), grant.organizationId, now))) throw NOT_FOUND();
  return grant;
}

export type SharedFormRow = { formId: string; formName: string; clubName: string; sharedOn: string; endsAt: string | null };

/** "Shared with you": only the forms named in the helper's own live grants. Names and dates, never answers. */
export async function listFormsSharedWithHelper(helper: MadeFormHelper, now = new Date()): Promise<SharedFormRow[]> {
  const prisma = getPrisma();
  const grants = await prisma.clubMadeFormHelpGrant.findMany({
    where: { helperKind: helper.kind, helperId: madeFormHelperId(helper), ...live(now) },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { formId: true, organizationId: true, expiresAt: true, createdAt: true, form: { select: { name: true } }, organization: { select: { name: true } } },
  });
  const eligible = await Promise.all(grants.map((grant) => helperEligible(helper.kind, madeFormHelperId(helper), grant.organizationId, now)));
  return grants.flatMap((grant, index) => (eligible[index] ? [{ formId: grant.formId, formName: grant.form.name, clubName: grant.organization.name, sharedOn: grant.createdAt.toISOString(), endsAt: grant.expiresAt?.toISOString() ?? null }] : []));
}

/** Whether the helper has any live share: for a menu link. Never throws for "none". */
export async function helperHasSharedForms(helper: MadeFormHelper, now = new Date()) {
  return (await listFormsSharedWithHelper(helper, now)).length > 0;
}

/** Opens one shared form's answers, read only. Writes a "viewed" audit row first; with no row there is no view. */
export async function openSharedMadeForm(helper: MadeFormHelper, formId: string, now = new Date()) {
  const grant = await liveGrantFor(helper, formId, now);
  const prisma = getPrisma();
  const club = await prisma.organization.findUnique({ where: { id: grant.organizationId }, select: { name: true } });
  const tracking = await loadMadeFormTracking(grant.organizationId, formId, now);
  await audit(HELP_AUDIT_ACTIONS.VIEWED, "A helper opened a club-made form's answers.", { kind: "HELPER", helper }, {
    organizationId: grant.organizationId, formId, grantId: grant.id, helperKind: helper.kind, helperId: madeFormHelperId(helper),
  });
  return { clubName: club?.name ?? "the club", endsAt: grant.expiresAt?.toISOString() ?? null, tracking: helperView(tracking) };
}

/**
 * What a helper may see of one form (#2100). Club money (the fee, what each family owed and how a reply was paid) is for the
 * director and deputy only, so none of it is passed on: the helper view keeps whether the club marked a reply paid, nothing more.
 */
function helperView(tracking: Awaited<ReturnType<typeof loadMadeFormTracking>>) {
  return {
    id: tracking.id,
    name: tracking.name,
    note: tracking.note,
    questions: tracking.questions,
    counts: tracking.counts,
    totals: tracking.totals,
    members: tracking.members.map((member) => ({
      memberId: member.memberId,
      name: member.name,
      state: member.state,
      expiresAt: member.expiresAt,
      withdrawnAt: member.withdrawnAt,
      answeredAt: member.answeredAt,
      reply: member.reply ? { id: member.reply.id, paid: member.reply.paid, paidAt: member.reply.paidAt, rows: member.reply.rows } : null,
    })),
  };
}

export type SharedMadeFormView = ReturnType<typeof helperView>;

// ---------------------------------------------------------------------------
// CSV

type CsvTracking = Awaited<ReturnType<typeof loadMadeFormTracking>>;

function csvFor(tracking: CsvTracking) {
  return madeFormCsv(
    { name: tracking.name, questions: tracking.questions },
    tracking.members.map((member) => ({ name: member.name, state: member.state, answeredAt: member.answeredAt, reply: member.reply ? { paid: member.reply.paid, rows: member.reply.rows } : null })),
  );
}

/** The director's or deputy's CSV of one form's answers. Logged. */
export async function buildMadeFormCsvForClub(viewer: ClubFormsViewer, organizationId: string, formId: string, now = new Date()) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  const tracking = await loadMadeFormTracking(organizationId, formId, now);
  await audit(HELP_AUDIT_ACTIONS.CSV_DOWNLOADED, "Downloaded a club-made form's answers as a CSV.", { kind: "CLUB_LEADER", accountId: leader.actor.accountId }, { organizationId, formId, rows: tracking.members.length });
  return { csv: csvFor(tracking), formId };
}

/** A helper's CSV of the form shared with them, only while their grant is live. Logged. */
export async function buildMadeFormCsvForHelper(helper: MadeFormHelper, formId: string, now = new Date()) {
  const grant = await liveGrantFor(helper, formId, now);
  const tracking = await loadMadeFormTracking(grant.organizationId, formId, now);
  await audit(HELP_AUDIT_ACTIONS.CSV_DOWNLOADED, "A helper downloaded a club-made form's answers as a CSV.", { kind: "HELPER", helper }, {
    organizationId: grant.organizationId, formId, grantId: grant.id, helperKind: helper.kind, helperId: madeFormHelperId(helper), rows: tracking.members.length,
  });
  return { csv: csvFor(tracking), formId };
}

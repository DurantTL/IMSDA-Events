import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  CLUB_LEDGER_FEATURE_KEY,
  buildClubLedgerYear,
  canUseClubLedger,
  clubLedgerKindLabels,
  conferenceToday,
  conferenceYear,
  parseLedgerYear,
  type ClubLedgerKind,
  type ClubLedgerYearView,
  type LedgerRow,
} from "@/modules/club-ledger/domain";
import { clubLedgerReceiptExpiryEnabled, isClubLedgerReceiptExpired, receiptExpiredMessage } from "@/modules/club-ledger/receipt-rules";
import { CLUB_DUES_CATEGORY } from "@/modules/club-ledger/dues-domain";
import type { ClubLedgerEntryInput, ClubLedgerVoidInput } from "@/modules/club-ledger/schemas";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * The optional club ledger (#1693). The callers (the page, the route handlers) have already checked the club role; every
 * function here also needs the feature switched on, and every write needs the director or deputy capability again, so a
 * write can never go through on the strength of a page that hid a button. Only this club's lines are ever read or
 * changed. Every add, edit and void is audited with ids, the kind and the amount only, never a description, name or reason.
 *
 * Who can use it in this first step: the club's director and deputy (and a staff user acting as the club's director through
 * the existing act-as, which is how the club's other tools treat staff). A registrar and a reporter are refused. An Area
 * Coordinator and staff without an act-as have no way in.
 */

/** Who changed it: the attendee account of a director or deputy, or a staff user acting as the club's director (#442). */
export type ClubLedgerActor = { accountId: string } | { userId: string; actAsId?: string; viaClubsAdministrator?: true };

export type ClubLedgerErrorCode = "FEATURE_OFF" | "ENTRY_NOT_FOUND" | "NOT_ALLOWED" | "ALREADY_VOIDED" | "MEMBER_NOT_FOUND" | "DUES_LINKED" | "DUPLICATE_KEY"
  | "RECEIPT_EXISTS" | "RECEIPT_NOT_FOUND" | "RECEIPT_EXPIRED" | "FILE_REQUIRED" | "FILE_EMPTY" | "FILE_TOO_LARGE" | "FILE_TYPE_NOT_ALLOWED";

export class ClubLedgerError extends Error {
  constructor(public readonly code: ClubLedgerErrorCode, message: string) {
    super(message);
    this.name = "ClubLedgerError";
  }
}

/** The year's view plus today's conference date, which the add form starts its Date field on. */
export type ClubLedgerPageView = ClubLedgerYearView & { today: string; receiptExpiry: boolean };

/** Whether this viewer and club may use the ledger: the one check the page and the route handlers share. */
export async function clubLedgerAvailable(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<boolean> {
  if (!canUseClubLedger(capabilities)) return false;
  return isClubFeatureEnabled(organizationId, CLUB_LEDGER_FEATURE_KEY);
}

/** What a ledger line needs on a list, a summary and an edit form. */
export const LEDGER_ROW_SELECT = { id: true, kind: true, amountCents: true, occurredOn: true, category: true, description: true, counterparty: true, voidedAt: true, voidReason: true, createdAt: true, duesRosterMemberId: true, receiptFileName: true, receiptContentType: true } as const;

/** The chosen year's ledger (the current conference year when none is chosen), or null when this viewer or club cannot use it. */
export async function loadClubLedger(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  yearParam: string | string[] | undefined,
  now = new Date(),
): Promise<ClubLedgerPageView | null> {
  if (!(await clubLedgerAvailable(organizationId, capabilities))) return null;
  const currentYear = conferenceYear(now);
  const year = parseLedgerYear(yearParam) ?? currentYear;
  const rows = await getPrisma().clubLedgerEntry.findMany({
    // Later years never change this year's view, so they are not read.
    where: { organizationId, occurredOn: { lt: `${year + 1}-01-01` } },
    select: LEDGER_ROW_SELECT,
  });
  const ledgerRows: LedgerRow[] = rows.map((row) => ({ ...row, kind: row.kind as ClubLedgerKind }));
  const view = buildClubLedgerYear(ledgerRows, year, currentYear);
  // Years that only have later lines still need to be in the filter.
  const later = await getPrisma().clubLedgerEntry.findMany({ where: { organizationId, occurredOn: { gte: `${year + 1}-01-01` } }, select: { occurredOn: true } });
  const years = [...new Set([...view.years, ...later.map((row) => Number(row.occurredOn.slice(0, 4)))])].sort((a, b) => b - a);
  return { ...view, years, today: conferenceToday(now), receiptExpiry: clubLedgerReceiptExpiryEnabled() };
}

export function actorFields(actor: ClubLedgerActor) {
  return "accountId" in actor ? { accountId: actor.accountId, userId: null } : { accountId: null, userId: actor.userId };
}

export function auditActor(actor: ClubLedgerActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } }
    : {
      actorUserId: actor.userId,
      metadata: { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) },
    };
}

export type Tx = Parameters<Parameters<ReturnType<typeof getPrisma>["$transaction"]>[0]>[0];

/** Inside a write: the club is an active club, the feature is on and the actor's capability still includes writes. */
export async function guardWrite(tx: Tx, organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">) {
  if (!canUseClubLedger(capabilities)) throw new ClubLedgerError("NOT_ALLOWED", "Your club role doesn't include this. Ask your club director.");
  const club = await tx.organization.findUnique({ where: { id: organizationId }, select: { type: true, isActive: true } });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new ClubLedgerError("FEATURE_OFF", "That page could not be found.");
  const feature = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: CLUB_LEDGER_FEATURE_KEY } },
    select: { id: true },
  });
  if (!feature) throw new ClubLedgerError("FEATURE_OFF", "That page could not be found.");
}

export async function addClubLedgerEntry(
  organizationId: string,
  input: ClubLedgerEntryInput,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubLedgerActor,
) {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const who = actorFields(actor);
    const created = await tx.clubLedgerEntry.create({
      data: {
        organizationId,
        kind: input.kind,
        amountCents: input.amountCents,
        occurredOn: input.occurredOn,
        category: input.category,
        description: input.description,
        counterparty: input.counterparty ?? null,
        createdByAccountId: who.accountId,
        createdByUserId: who.userId,
        updatedByAccountId: who.accountId,
        updatedByUserId: who.userId,
      },
      select: { id: true },
    });
    const audit = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_LEDGER_ENTRY_ADDED",
      entityType: "ClubLedgerEntry",
      entityId: created.id,
      summary: `Added a ${clubLedgerKindLabels[input.kind].toLowerCase()} line to the club ledger.`,
      metadata: { organizationId, entryId: created.id, kind: input.kind, amountCents: input.amountCents, ...audit.metadata },
    }, tx);
    return { id: created.id };
  });
}

export async function updateClubLedgerEntry(
  organizationId: string,
  entryId: string,
  input: ClubLedgerEntryInput,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubLedgerActor,
) {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const current = await tx.clubLedgerEntry.findFirst({ where: { id: entryId, organizationId }, select: { id: true, kind: true, amountCents: true, voidedAt: true, duesRosterMemberId: true, receiptStorageKey: true } });
    if (!current) throw new ClubLedgerError("ENTRY_NOT_FOUND", "That line could not be found.");
    if (current.voidedAt) throw new ClubLedgerError("ALREADY_VOIDED", "That line was voided and can't be changed. Add a new line instead.");
    // Moving a line with a receipt into a year whose receipts are no longer kept would have the next sweep delete it silently.
    if (clubLedgerReceiptExpiryEnabled() && current.receiptStorageKey && isClubLedgerReceiptExpired(input.occurredOn, conferenceToday(new Date()))) {
      throw new ClubLedgerError("RECEIPT_EXPIRED", receiptExpiredMessage(input.occurredOn));
    }
    // A dues payment stays money in under Dues, so what a member has paid and the ledger can't disagree.
    if (current.duesRosterMemberId && (input.kind !== "INCOME" || input.category !== CLUB_DUES_CATEGORY)) {
      throw new ClubLedgerError("DUES_LINKED", "A dues payment stays money in under Dues. Void it and add a new line instead.");
    }
    const who = actorFields(actor);
    // Scoped to the club and to a line not yet voided in the write itself, so an id from another club, or a line voided a
    // moment ago, changes nothing.
    const updated = await tx.clubLedgerEntry.updateMany({
      where: { id: entryId, organizationId, voidedAt: null },
      data: {
        kind: input.kind,
        amountCents: input.amountCents,
        occurredOn: input.occurredOn,
        category: input.category,
        description: input.description,
        counterparty: input.counterparty ?? null,
        updatedByAccountId: who.accountId,
        updatedByUserId: who.userId,
      },
    });
    if (updated.count === 0) throw new ClubLedgerError("ALREADY_VOIDED", "That line was voided and can't be changed. Add a new line instead.");
    const audit = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_LEDGER_ENTRY_UPDATED",
      entityType: "ClubLedgerEntry",
      entityId: entryId,
      summary: `Changed a ${clubLedgerKindLabels[input.kind].toLowerCase()} line in the club ledger.`,
      metadata: {
        organizationId,
        entryId,
        kind: input.kind,
        amountCents: input.amountCents,
        previousKind: current.kind,
        previousAmountCents: current.amountCents,
        ...audit.metadata,
      },
    }, tx);
    return { id: entryId };
  });
}

/** Voids a line: it stays in the list with who, when and why, and stops counting. There is no way to delete one. */
export async function voidClubLedgerEntry(
  organizationId: string,
  entryId: string,
  input: ClubLedgerVoidInput,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubLedgerActor,
) {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const current = await tx.clubLedgerEntry.findFirst({ where: { id: entryId, organizationId }, select: { id: true, kind: true, amountCents: true, voidedAt: true } });
    if (!current) throw new ClubLedgerError("ENTRY_NOT_FOUND", "That line could not be found.");
    if (current.voidedAt) throw new ClubLedgerError("ALREADY_VOIDED", "That line is already voided.");
    const who = actorFields(actor);
    const voided = await tx.clubLedgerEntry.updateMany({
      where: { id: entryId, organizationId, voidedAt: null },
      data: { voidedAt: new Date(), voidedByAccountId: who.accountId, voidedByUserId: who.userId, voidReason: input.reason },
    });
    if (voided.count === 0) throw new ClubLedgerError("ALREADY_VOIDED", "That line is already voided.");
    const audit = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_LEDGER_ENTRY_VOIDED",
      entityType: "ClubLedgerEntry",
      entityId: entryId,
      summary: `Voided a ${clubLedgerKindLabels[current.kind as ClubLedgerKind].toLowerCase()} line in the club ledger.`,
      metadata: { organizationId, entryId, kind: current.kind, amountCents: current.amountCents, ...audit.metadata },
    }, tx);
    return { id: entryId };
  });
}

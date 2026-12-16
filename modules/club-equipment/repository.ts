import "server-only";

import { Prisma } from "@prisma/client";

import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { conferenceToday } from "@/modules/club-calendar/domain";
import {
  CLUB_EQUIPMENT_FEATURE_KEY,
  EQUIPMENT_ITEMS_PER_CLUB_MAX,
  canManageClubEquipment,
  conditionAfterReturn,
  daysOverdue,
  isEquipmentCondition,
  isLoanOverdue,
  quantityAvailable,
  quantityOut,
  type EquipmentCondition,
} from "@/modules/club-equipment/domain";
import type { ClubEquipmentCreateInput, ClubEquipmentLendInput, ClubEquipmentReturnInput, ClubEquipmentUpdateInput } from "@/modules/club-equipment/schemas";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { clubRosterAttendeeTypeLabels, clubYearFor } from "@/modules/club-rosters/domain";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * Optional club equipment (#1699): what a club's director or deputy keeps on its list and has lent out. The callers (the
 * page, the route handlers) have already checked the club role; every write here also needs the feature switched on and only
 * touches this club's rows. A borrower is a person on this club year's roster (a member or staff); nothing here creates an
 * account or an access. Every change is audited with ids, counts and conditions, never a name, a place or a note.
 */

/** Who did it: the attendee account of a director or deputy, or a staff user acting as the club's director (#442). */
export type ClubEquipmentActor = { accountId: string } | { userId: string; actAsId?: string; viaClubsAdministrator?: true };

export type ClubEquipmentErrorCode =
  | "FEATURE_OFF" | "ITEM_NOT_FOUND" | "LOAN_NOT_FOUND" | "MEMBER_NOT_FOUND"
  | "NOT_ENOUGH_AVAILABLE" | "ALREADY_RETURNED" | "LIMIT_REACHED" | "ITEM_OUT" | "QUANTITY_BELOW_OUT" | "DUE_IN_PAST";

export class ClubEquipmentError extends Error {
  constructor(public readonly code: ClubEquipmentErrorCode, message: string) {
    super(message);
    this.name = "ClubEquipmentError";
  }
}

export type ClubEquipmentOpenLoan = { id: string; borrowerName: string; quantity: number; dueDate: string; overdueDays: number };
export type ClubEquipmentItemView = {
  id: string;
  name: string;
  quantity: number;
  condition: EquipmentCondition;
  location: string | null;
  notes: string | null;
  out: number;
  available: number;
  openLoans: ClubEquipmentOpenLoan[];
};
export type ClubEquipmentOverdue = { loanId: string; itemId: string; itemName: string; borrowerName: string; quantity: number; dueDate: string; overdueDays: number };
export type ClubEquipmentPerson = { id: string; name: string; typeLabel: string };
export type ClubEquipmentList = {
  today: string;
  items: ClubEquipmentItemView[];
  overdue: ClubEquipmentOverdue[];
  /** Everyone who can borrow: this club year's active roster (members and staff). */
  people: ClubEquipmentPerson[];
};

/** Whether this viewer and club may manage equipment: the one check the page and the route handlers share. */
export async function clubEquipmentAvailable(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<boolean> {
  if (!canManageClubEquipment(capabilities)) return false;
  return isClubFeatureEnabled(organizationId, CLUB_EQUIPMENT_FEATURE_KEY);
}

/** The club's equipment with what is out, the overdue list and who can borrow, or null when this viewer or club may not manage it. */
export async function loadClubEquipment(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">, now = new Date()): Promise<ClubEquipmentList | null> {
  if (!(await clubEquipmentAvailable(organizationId, capabilities))) return null;
  const prisma = getPrisma();
  const today = conferenceToday(now);
  const [items, members] = await Promise.all([
    prisma.clubEquipmentItem.findMany({
      where: { organizationId },
      select: {
        id: true, name: true, quantity: true, condition: true, location: true, notes: true,
        loans: { where: { returnedAt: null }, select: { id: true, borrowerName: true, quantity: true, dueDate: true, returnedAt: true } },
      },
    }),
    prisma.clubRosterMember.findMany({
      where: { organizationId, clubYear: clubYearFor(now), status: "ACTIVE" },
      select: { id: true, attendeeType: true, person: { select: { firstName: true, lastName: true } } },
    }),
  ]);
  const views: ClubEquipmentItemView[] = items
    .map((item) => {
      const openLoans = item.loans
        .map((loan) => ({ id: loan.id, borrowerName: loan.borrowerName, quantity: loan.quantity, dueDate: loan.dueDate, overdueDays: daysOverdue(loan.dueDate, today) }))
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
      return {
        id: item.id,
        name: item.name,
        quantity: item.quantity,
        condition: isEquipmentCondition(item.condition) ? item.condition : "GOOD",
        location: item.location,
        notes: item.notes,
        out: quantityOut(openLoans),
        available: quantityAvailable(item.quantity, openLoans),
        openLoans,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const overdue = views
    .flatMap((item) => item.openLoans
      .filter((loan) => isLoanOverdue({ dueDate: loan.dueDate, returnedAt: null }, today))
      .map((loan) => ({ loanId: loan.id, itemId: item.id, itemName: item.name, borrowerName: loan.borrowerName, quantity: loan.quantity, dueDate: loan.dueDate, overdueDays: loan.overdueDays })))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.loanId.localeCompare(b.loanId));
  const people = members
    .map((row) => ({ id: row.id, name: row.person ? formatPersonName(row.person) : "Unnamed", typeLabel: clubRosterAttendeeTypeLabels[row.attendeeType] }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { today, items: views, overdue, people };
}

/** The count the Club tools tile shows: items, and how many loans are overdue. Read only for a role that can open the page. */
export async function clubEquipmentStatus(organizationId: string, now = new Date()): Promise<{ items: number; overdue: number }> {
  const prisma = getPrisma();
  const [items, overdue] = await Promise.all([
    prisma.clubEquipmentItem.count({ where: { organizationId } }),
    prisma.clubEquipmentLoan.count({ where: { organizationId, returnedAt: null, dueDate: { lt: conferenceToday(now) } } }),
  ]);
  return { items, overdue };
}

function actorFields(actor: ClubEquipmentActor) {
  return "accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId };
}

function returnActorFields(actor: ClubEquipmentActor) {
  return "accountId" in actor ? { returnedByAccountId: actor.accountId } : { returnedByUserId: actor.userId };
}

function auditActor(actor: ClubEquipmentActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } }
    : {
      actorUserId: actor.userId,
      metadata: { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) },
    };
}

type Tx = Prisma.TransactionClient;

async function requireFeature(tx: Tx, organizationId: string) {
  const on = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: CLUB_EQUIPMENT_FEATURE_KEY } },
    select: { id: true },
  });
  if (!on) throw new ClubEquipmentError("FEATURE_OFF", "That page could not be found.");
}

async function recordAudit(tx: Tx, actor: ClubEquipmentActor, action: string, entityType: "ClubEquipmentItem" | "ClubEquipmentLoan", entityId: string, summary: string, metadata: Record<string, Prisma.InputJsonValue>) {
  const who = auditActor(actor);
  await writeAuditLog({
    ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
    action,
    entityType,
    entityId,
    summary,
    metadata: { ...metadata, ...who.metadata },
  }, tx);
}

const itemNotFound = () => new ClubEquipmentError("ITEM_NOT_FOUND", "That item could not be found.");

/**
 * One of this club's items, locked for the rest of the transaction so two lends at once cannot both take the last one.
 * A made-up id and another club's item give the same "not found".
 */
async function lockItem(tx: Tx, organizationId: string, itemId: string) {
  const locked = await tx.clubEquipmentItem.updateMany({ where: { id: itemId, organizationId }, data: { updatedAt: new Date() } });
  if (locked.count === 0) throw itemNotFound();
  const item = await tx.clubEquipmentItem.findFirst({ where: { id: itemId, organizationId }, select: { id: true, quantity: true, condition: true, name: true, location: true, notes: true } });
  if (!item) throw itemNotFound();
  return item;
}

async function outNow(tx: Tx, itemId: string): Promise<number> {
  const result = await tx.clubEquipmentLoan.aggregate({ where: { itemId, returnedAt: null }, _sum: { quantity: true } });
  return result._sum.quantity ?? 0;
}

/** Adds an item to the club's list. Needs the feature on and room under the limit. */
export async function createClubEquipmentItem(organizationId: string, input: ClubEquipmentCreateInput, actor: ClubEquipmentActor): Promise<{ id: string }> {
  return getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    if ((await tx.clubEquipmentItem.count({ where: { organizationId } })) >= EQUIPMENT_ITEMS_PER_CLUB_MAX) {
      throw new ClubEquipmentError("LIMIT_REACHED", `A club can list at most ${EQUIPMENT_ITEMS_PER_CLUB_MAX} items. Delete one first.`);
    }
    const created = await tx.clubEquipmentItem.create({
      data: { organizationId, name: input.name, quantity: input.quantity, condition: input.condition, location: input.location ?? null, notes: input.notes ?? null, ...actorFields(actor) },
      select: { id: true },
    });
    await recordAudit(tx, actor, "CLUB_EQUIPMENT_ITEM_ADDED", "ClubEquipmentItem", created.id, "Added an item to the club's equipment list.", { organizationId, quantity: input.quantity, condition: input.condition });
    return created;
  });
}

/** Changes an item. The count can't go below how many are out. */
export async function updateClubEquipmentItem(organizationId: string, itemId: string, input: ClubEquipmentUpdateInput, actor: ClubEquipmentActor): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    const item = await lockItem(tx, organizationId, itemId);
    const data: Prisma.ClubEquipmentItemUncheckedUpdateInput = {};
    const changed: string[] = [];
    if (input.quantity !== undefined && input.quantity !== item.quantity) {
      const out = await outNow(tx, item.id);
      if (input.quantity < out) throw new ClubEquipmentError("QUANTITY_BELOW_OUT", `${out} are out on loan, so the count can't be lower than that. Take them back first.`);
      data.quantity = input.quantity;
      changed.push("quantity");
    }
    if (input.name !== undefined && input.name !== item.name) { data.name = input.name; changed.push("name"); }
    if (input.condition !== undefined && input.condition !== item.condition) { data.condition = input.condition; changed.push("condition"); }
    if (input.location !== undefined && input.location !== item.location) { data.location = input.location; changed.push("location"); }
    if (input.notes !== undefined && input.notes !== item.notes) { data.notes = input.notes; changed.push("notes"); }
    if (changed.length === 0) return;
    await tx.clubEquipmentItem.update({ where: { id: item.id }, data });
    await recordAudit(tx, actor, "CLUB_EQUIPMENT_ITEM_UPDATED", "ClubEquipmentItem", item.id, "Changed an item on the club's equipment list.", { organizationId, changed });
  });
}

/** Deletes an item and its loan history. Refused while any of it is out. */
export async function deleteClubEquipmentItem(organizationId: string, itemId: string, actor: ClubEquipmentActor): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    const item = await lockItem(tx, organizationId, itemId);
    const out = await outNow(tx, item.id);
    if (out > 0) throw new ClubEquipmentError("ITEM_OUT", `${out} of this item ${out === 1 ? "is" : "are"} out on loan. Take ${out === 1 ? "it" : "them"} back before deleting.`);
    const loans = await tx.clubEquipmentLoan.count({ where: { itemId: item.id } });
    const removed = await tx.clubEquipmentItem.deleteMany({ where: { id: item.id, organizationId } });
    if (removed.count === 0) throw itemNotFound();
    await recordAudit(tx, actor, "CLUB_EQUIPMENT_ITEM_DELETED", "ClubEquipmentItem", item.id, "Deleted an item from the club's equipment list.", { organizationId, loansDeleted: loans });
  });
}

/**
 * Lends some of an item to a person on this club year's active roster, due on a calendar date that is not already past.
 * There must be that many on the shelf.
 */
export async function lendClubEquipment(organizationId: string, itemId: string, input: ClubEquipmentLendInput, actor: ClubEquipmentActor, now = new Date()): Promise<{ id: string }> {
  if (input.dueDate < conferenceToday(now)) throw new ClubEquipmentError("DUE_IN_PAST", "The due date can't be in the past.");
  return getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    const item = await lockItem(tx, organizationId, itemId);
    const member = await tx.clubRosterMember.findFirst({
      where: { id: input.borrowerMemberId, organizationId, clubYear: clubYearFor(now), status: "ACTIVE" },
      select: { id: true, person: { select: { firstName: true, lastName: true } } },
    });
    if (!member) throw new ClubEquipmentError("MEMBER_NOT_FOUND", "That person isn't on this club's roster.");
    const available = item.quantity - (await outNow(tx, item.id));
    if (input.quantity > available) {
      throw new ClubEquipmentError("NOT_ENOUGH_AVAILABLE", available <= 0 ? "None are on the shelf right now." : `Only ${available} ${available === 1 ? "is" : "are"} on the shelf right now.`);
    }
    const loan = await tx.clubEquipmentLoan.create({
      data: {
        organizationId, itemId: item.id, quantity: input.quantity, borrowerMemberId: member.id,
        borrowerName: member.person ? formatPersonName(member.person) : "Unnamed", dueDate: input.dueDate, ...actorFields(actor),
      },
      select: { id: true },
    });
    await recordAudit(tx, actor, "CLUB_EQUIPMENT_LENT", "ClubEquipmentLoan", loan.id, "Lent club equipment.", { organizationId, itemId: item.id, quantity: input.quantity, borrowerMemberId: member.id, dueDate: input.dueDate });
    return loan;
  });
}

/** Takes a loan back with the condition it came back in. An item's own condition drops if it came back worse. */
export async function returnClubEquipment(organizationId: string, loanId: string, input: ClubEquipmentReturnInput, actor: ClubEquipmentActor, now = new Date()): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    const found = await tx.clubEquipmentLoan.findFirst({ where: { id: loanId, organizationId }, select: { id: true, itemId: true, quantity: true, dueDate: true } });
    if (!found) throw new ClubEquipmentError("LOAN_NOT_FOUND", "That loan could not be found.");
    const item = await lockItem(tx, organizationId, found.itemId);
    // Closed only while still open: a second return racing the first changes nothing and says so.
    const closed = await tx.clubEquipmentLoan.updateMany({
      where: { id: found.id, organizationId, returnedAt: null },
      data: { returnedAt: now, returnedCondition: input.condition, ...returnActorFields(actor) },
    });
    if (closed.count === 0) throw new ClubEquipmentError("ALREADY_RETURNED", "That loan was already taken back.");
    const current = isEquipmentCondition(item.condition) ? item.condition : "GOOD";
    const next = conditionAfterReturn(current, input.condition);
    if (next !== current) await tx.clubEquipmentItem.update({ where: { id: item.id }, data: { condition: next } });
    await recordAudit(tx, actor, "CLUB_EQUIPMENT_RETURNED", "ClubEquipmentLoan", found.id, "Took club equipment back.", {
      organizationId, itemId: item.id, quantity: found.quantity, returnedCondition: input.condition, wasOverdue: found.dueDate < conferenceToday(now), itemConditionChanged: next !== current,
    });
  });
}

import "server-only";

import { randomUUID } from "node:crypto";
import { InformationFormScope, Prisma, type FormRosterEntrySource } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { findPeople } from "@/modules/system-admin/people-directory";
import { scopeKeyFor, scopeWhere, type InformationFormTarget } from "@/modules/information-forms/domain";
import { FormRosterError } from "@/modules/form-rosters/errors";
import { ROSTER_MAX_ENTRIES, ROSTER_MAX_LISTS_PER_SCOPE, type RosterPerson } from "@/modules/form-rosters/domain";

/**
 * Saved people lists (#2185). Every read and write takes the target (GENERAL, or one event) and finds the list inside it, so
 * an id from another scope is simply "not found". Who may call these is decided by the route (system administrator, or
 * MANAGE_FORMS on the event). A list is personal data: every change is audited with counts only, never an address or a
 * name, and nothing here decides who may fill a form.
 */

const NOT_FOUND = "That people list was not found.";

function audit(tx: Prisma.TransactionClient, target: InformationFormTarget, actorUserId: string, rosterId: string, action: string, summary: string, metadata: Record<string, Prisma.InputJsonValue>) {
  return tx.auditLog.create({ data: {
    ...(target.scope === "EVENT" ? { eventId: target.eventId } : {}),
    actorUserId, action, entityType: "FormRoster", entityId: rosterId,
    correlationId: randomUUID(), summary, metadata: { scope: target.scope, ...metadata, productionWrite: false },
  } });
}

async function lockedRoster(tx: Prisma.TransactionClient, target: InformationFormTarget, rosterId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string; name: string }>>`SELECT "id", "name" FROM "FormRoster" WHERE "id" = ${rosterId} AND "scopeKey" = ${scopeKeyFor(target)} FOR UPDATE`;
  if (rows.length === 0) throw new FormRosterError("ROSTER_NOT_FOUND", NOT_FOUND);
  return rows[0]!;
}

export async function listRosters(target: InformationFormTarget) {
  const rosters = await getPrisma().formRoster.findMany({
    where: scopeWhere(target), orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, name: true, updatedAt: true, _count: { select: { entries: true } } },
  });
  return rosters.map(({ _count, ...roster }) => ({ ...roster, entryCount: _count.entries }));
}

export async function getRoster(target: InformationFormTarget, rosterId: string) {
  const roster = await getPrisma().formRoster.findFirst({
    where: { id: rosterId, ...scopeWhere(target) },
    select: { id: true, name: true, updatedAt: true, entries: { orderBy: [{ email: "asc" }], select: { id: true, email: true, name: true, source: true, createdAt: true } } },
  });
  if (!roster) throw new FormRosterError("ROSTER_NOT_FOUND", NOT_FOUND);
  return roster;
}

export async function createRoster(target: InformationFormTarget, actorUserId: string, name: string) {
  const prisma = getPrisma();
  if (await prisma.formRoster.count({ where: scopeWhere(target) }) >= ROSTER_MAX_LISTS_PER_SCOPE) {
    throw new FormRosterError("ROSTER_FULL", `There can be at most ${ROSTER_MAX_LISTS_PER_SCOPE} people lists here. Delete one you no longer use first.`);
  }
  try {
    return await prisma.$transaction(async (tx) => {
      const roster = await tx.formRoster.create({
        data: {
          scope: target.scope === "EVENT" ? InformationFormScope.EVENT : InformationFormScope.GENERAL,
          eventId: target.scope === "EVENT" ? target.eventId : null,
          scopeKey: scopeKeyFor(target), name, createdByUserId: actorUserId,
        },
        select: { id: true, name: true, updatedAt: true },
      });
      await audit(tx, target, actorUserId, roster.id, "FORM_ROSTER_CREATED", "Created a people list.", {});
      return { ...roster, entryCount: 0 };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new FormRosterError("ROSTER_NAME_TAKEN", "A people list with that name already exists here. Choose a different name.");
    throw error;
  }
}

export async function deleteRoster(target: InformationFormTarget, actorUserId: string, rosterId: string) {
  await getPrisma().$transaction(async (tx) => {
    await lockedRoster(tx, target, rosterId);
    const entryCount = await tx.formRosterEntry.count({ where: { rosterId } });
    await tx.formRoster.delete({ where: { id: rosterId } });
    await audit(tx, target, actorUserId, rosterId, "FORM_ROSTER_DELETED", "Deleted a people list.", { entryCount });
  });
}

export type RosterAddition = RosterPerson & { source: FormRosterEntrySource };

/** Adds people the list does not already have. Returns how many were added and how many were already on it. */
export async function addRosterEntries(target: InformationFormTarget, actorUserId: string, rosterId: string, people: readonly RosterAddition[]) {
  if (people.length === 0) return { added: 0, alreadyOnList: 0 };
  return getPrisma().$transaction(async (tx) => {
    await lockedRoster(tx, target, rosterId);
    const existing = new Set((await tx.formRosterEntry.findMany({ where: { rosterId }, select: { email: true } })).map((entry) => entry.email));
    const fresh = people.filter((person, index) => !existing.has(person.email) && people.findIndex((other) => other.email === person.email) === index);
    if (existing.size + fresh.length > ROSTER_MAX_ENTRIES) {
      throw new FormRosterError("ROSTER_FULL", `A people list holds at most ${ROSTER_MAX_ENTRIES} people. This would make it ${existing.size + fresh.length}.`);
    }
    if (fresh.length > 0) await tx.formRosterEntry.createMany({ data: fresh.map((person) => ({ rosterId, email: person.email, name: person.name, source: person.source })), skipDuplicates: true });
    await tx.formRoster.update({ where: { id: rosterId }, data: { updatedAt: new Date() } });
    const sources = [...new Set(fresh.map((person) => person.source))];
    await audit(tx, target, actorUserId, rosterId, "FORM_ROSTER_PEOPLE_ADDED", `Added ${fresh.length} ${fresh.length === 1 ? "person" : "people"} to a people list.`, {
      addedCount: fresh.length, alreadyOnListCount: people.length - fresh.length, sources, newEntryCount: existing.size + fresh.length,
    });
    return { added: fresh.length, alreadyOnList: people.length - fresh.length };
  });
}

export async function removeRosterEntry(target: InformationFormTarget, actorUserId: string, rosterId: string, entryId: string) {
  await getPrisma().$transaction(async (tx) => {
    await lockedRoster(tx, target, rosterId);
    const removed = await tx.formRosterEntry.deleteMany({ where: { id: entryId, rosterId } });
    if (removed.count !== 1) throw new FormRosterError("ENTRY_NOT_FOUND", "That person is not on this list.");
    await tx.formRoster.update({ where: { id: rosterId }, data: { updatedAt: new Date() } });
    await audit(tx, target, actorUserId, rosterId, "FORM_ROSTER_PERSON_REMOVED", "Removed a person from a people list.", {});
  });
}

/** A directory search for the "pick from people" source: ids, names and addresses; capped. Callers allow system administrators only. */
export async function searchPeopleForRoster(query: string) {
  const people = await findPeople(query, "full");
  return people.slice(0, 20).flatMap((person) => {
    const id = person.staffId ?? person.accountId;
    if (!id || !person.email) return [];
    return [{ kind: person.staffId ? ("staff" as const) : ("account" as const), id, name: person.name, email: person.email }];
  });
}

/** Resolves picked people on the server, so an address on a list that claims to come from the directory really did. */
export async function resolvePickedPeople(picks: ReadonlyArray<{ kind: "staff" | "account"; id: string }>): Promise<RosterAddition[]> {
  const prisma = getPrisma();
  const staffIds = picks.filter((pick) => pick.kind === "staff").map((pick) => pick.id);
  const accountIds = picks.filter((pick) => pick.kind === "account").map((pick) => pick.id);
  const [users, accounts] = await Promise.all([
    staffIds.length === 0 ? [] : prisma.user.findMany({ where: { id: { in: staffIds } }, select: { email: true, displayName: true } }),
    accountIds.length === 0 ? [] : prisma.attendeeAccount.findMany({ where: { id: { in: accountIds } }, select: { email: true, displayName: true } }),
  ]);
  return [...users, ...accounts].flatMap((person) => person.email ? [{ email: person.email.trim().toLowerCase(), name: (person.displayName ?? "").trim(), source: "PERSON" as const }] : []);
}

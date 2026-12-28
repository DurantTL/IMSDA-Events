import type { Prisma } from "@prisma/client";
import { loadPersonTrees } from "@/modules/people/person-tree";

/**
 * What a change to a person record does to attendee groups (#89). Both run inside the changing transaction.
 */

/** Every record that stands for the same human as this one (merged records), itself included. */
const sameHuman = async (tx: Prisma.TransactionClient, personId: string) => [...(await loadPersonTrees(tx, [personId])).get(personId)!];

/**
 * An attendee row got a new Person record for the same human (a name correction, or a re-import rename), so their places
 * on waiting lists and their live rules and preferences follow, whichever of their merged records a rule names. Never
 * call this for a substitution, which is a different human. A rule is copied, not moved, while another attendee row of
 * the event still has an old record.
 */
export async function carryRulesToReplacedPerson(tx: Prisma.TransactionClient, input: { eventId: string; attendeeId: string; fromPersonId: string; toPersonId: string }) {
  const { eventId, attendeeId, fromPersonId, toPersonId } = input;
  if (fromPersonId === toPersonId) return;
  const from = await sameHuman(tx, fromPersonId);
  // Typed override reasons about them are about the new record too.
  await tx.attendeeGroupMembership.updateMany({ where: { eventId, overrideAboutPersonIds: { hasSome: from } }, data: { overrideAboutPersonIds: { push: toPersonId } } });
  // Their place in line moves with them, keeping when they joined it.
  const waits = await tx.attendeeGroupWaitlistEntry.findMany({ where: { eventId, attendeeId, endedAt: null, personId: { in: from.filter((id) => id !== toPersonId) } }, orderBy: [{ addedAt: "asc" }, { id: "asc" }] });
  for (const wait of waits) {
    const taken = await tx.attendeeGroupWaitlistEntry.findMany({ where: { groupId: wait.groupId, personId: toPersonId, endedAt: null } });
    // The new record can hold one place; the earlier one is kept.
    if (taken.length > 0) await tx.attendeeGroupWaitlistEntry.updateMany({ where: { id: { in: taken.map((row) => row.id) } }, data: { endedAt: new Date() } });
    const addedAt = [wait, ...taken].map((row) => row.addedAt).sort((left, right) => left.getTime() - right.getTime())[0]!;
    await tx.attendeeGroupWaitlistEntry.updateMany({ where: { id: wait.id }, data: { personId: toPersonId, addedAt } });
  }
  const rules = await tx.attendeeGroupRule.findMany({ where: { eventId, removedAt: null, OR: [{ personAId: { in: from } }, { personBId: { in: from } }] } });
  if (rules.length === 0) return;
  const stillUsed = (await tx.registrationAttendee.count({ where: { eventId, personId: { in: from }, id: { not: attendeeId } } })) > 0;
  // Hard rules first, so a preference never takes a pair's one place from them.
  const order = ["KEEP_APART", "KEEP_TOGETHER", "WOULD_LIKE"];
  for (const rule of [...rules].sort((left, right) => order.indexOf(left.kind) - order.indexOf(right.kind))) {
    const other = from.includes(rule.personAId) ? rule.personBId : rule.personAId;
    if (other === toPersonId || from.includes(other)) continue;
    const [personAId, personBId] = [other, toPersonId].sort() as [string, string];
    const there = await tx.attendeeGroupRule.findFirst({ where: { eventId, removedAt: null, groupTypeId: rule.groupTypeId, personAId, personBId }, select: { id: true, kind: true } });
    if (there && !(there.kind === "WOULD_LIKE" && rule.kind !== "WOULD_LIKE")) {
      if (there.kind === rule.kind) await tx.attendeeGroupRule.update({ where: { id: there.id }, data: { copiedFromRuleId: rule.id } });
      continue;
    }
    // A hard rule replaces a preference on the same pair.
    if (there) await tx.attendeeGroupRule.update({ where: { id: there.id }, data: { removedAt: new Date() } });
    if (stillUsed) {
      await tx.attendeeGroupRule.create({ data: { eventId, groupTypeId: rule.groupTypeId, kind: rule.kind, personAId, personBId, createdAt: rule.createdAt, createdByUserId: rule.createdByUserId, copiedFromRuleId: rule.id } });
    } else {
      await tx.attendeeGroupRule.update({ where: { id: rule.id }, data: { personAId, personBId } });
    }
  }
}

/**
 * Clears the typed override reasons that may be about an anonymized person (or a record merged with theirs): their own
 * memberships, and those whose override involved them, by a rule or by their registration.
 */
export async function clearOverrideReasonsForPerson(tx: Prisma.TransactionClient, personId: string) {
  const ids = await sameHuman(tx, personId);
  await tx.attendeeGroupMembership.updateMany({
    where: { overrideReason: { not: null }, OR: [{ personId: { in: ids } }, { overrideAboutPersonIds: { hasSome: ids } }] },
    data: { overrideReason: null },
  });
}

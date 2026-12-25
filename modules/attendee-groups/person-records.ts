import type { Prisma } from "@prisma/client";

/**
 * What a change to a person record does to attendee groups (#89). Both run inside the changing transaction.
 */

/**
 * An attendee row got a new Person record for the same human (a name correction, or a re-import rename), so their live
 * keep-together and keep-apart rules follow. Never call this for a substitution, which is a different human. The rule
 * stays on the old record too when that record is still on another attendee row of the event.
 */
export async function carryRulesToReplacedPerson(tx: Prisma.TransactionClient, input: { eventId: string; attendeeId: string; fromPersonId: string; toPersonId: string }) {
  const { eventId, attendeeId, fromPersonId, toPersonId } = input;
  if (fromPersonId === toPersonId) return;
  const rules = await tx.attendeeGroupRule.findMany({ where: { eventId, removedAt: null, OR: [{ personAId: fromPersonId }, { personBId: fromPersonId }] } });
  if (rules.length === 0) return;
  const stillUsed = (await tx.registrationAttendee.count({ where: { eventId, personId: fromPersonId, id: { not: attendeeId } } })) > 0;
  for (const rule of rules) {
    const other = rule.personAId === fromPersonId ? rule.personBId : rule.personAId;
    if (other === toPersonId) continue;
    const [personAId, personBId] = [other, toPersonId].sort() as [string, string];
    const there = await tx.attendeeGroupRule.findFirst({ where: { eventId, removedAt: null, groupTypeId: rule.groupTypeId, personAId, personBId }, select: { id: true } });
    if (there) continue;
    if (stillUsed) {
      await tx.attendeeGroupRule.create({ data: { eventId, groupTypeId: rule.groupTypeId, kind: rule.kind, personAId, personBId, createdAt: rule.createdAt, createdByUserId: rule.createdByUserId } });
    } else {
      await tx.attendeeGroupRule.update({ where: { id: rule.id }, data: { personAId, personBId } });
    }
  }
}

/**
 * Clears the typed override reasons about an anonymized person: on their own memberships, and on those that overrode a
 * rule naming them.
 */
export async function clearOverrideReasonsForPerson(tx: Prisma.TransactionClient, personId: string) {
  const rules = await tx.attendeeGroupRule.findMany({ where: { OR: [{ personAId: personId }, { personBId: personId }] }, select: { id: true } });
  await tx.attendeeGroupMembership.updateMany({
    where: { overrideReason: { not: null }, OR: [{ personId }, { overriddenRuleKeys: { hasSome: rules.map((rule) => rule.id) } }] },
    data: { overrideReason: null },
  });
}

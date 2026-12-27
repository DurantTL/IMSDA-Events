import "server-only";

import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { isSerializationFailure, pauseBeforeRetry } from "@/lib/prisma-errors";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { certificateActiveKey } from "@/modules/club-certificates/domain";
import { lockClubOrders } from "@/modules/club-orders/repository";
import { isClassListEntry } from "@/modules/honors/class-list-entries";
import { classSlotConflict } from "@/modules/honors/domain";
import { offeringSiteId } from "@/modules/honors/locations";
import { lockPersonHonor, personHonorKey } from "@/modules/honors/person-honor-lock";
import { HonorConfigurationError, listHonors } from "@/modules/honors/repository";
import { Prisma } from "@prisma/client";

const refuse = (message: string) => new HonorConfigurationError("HONOR_CODE_CONFLICT", message);

/**
 * Combines one class-list entry into the real honor it repeats: everything recorded against the entry moves to that
 * honor and the entry is removed. All or nothing. The audit log keeps the removed row and what moved. Anything that
 * can't be moved without guessing refuses the whole pair.
 */
async function combineOne(tx: Prisma.TransactionClient, fromId: string, intoId: string, actorUserId: string) {
  // Hold both honor rows first: anything new pointing at either one now waits, so what is checked is what moves.
  await tx.$queryRaw`SELECT "id" FROM "Honor" WHERE "id" IN (${fromId}, ${intoId}) ORDER BY "id" FOR UPDATE`;
  const [from, into] = await Promise.all([
    tx.honor.findUnique({ where: { id: fromId } }),
    tx.honor.findUnique({ where: { id: intoId } }),
  ]);
  if (!from || !into) throw new HonorConfigurationError("HONOR_NOT_FOUND", "That honor is no longer in the catalog.");
  if (from.id === into.id) throw refuse("Choose a different honor to combine into.");
  if (!isClassListEntry(from)) throw refuse("Only entries that came from a class list can be combined here.");
  if (isClassListEntry(into)) throw refuse("Combine into a real honor, not another class-list entry.");
  if (await tx.requirementSet.count({ where: { honorId: from.id } })) {
    throw refuse("This entry has its own requirement text, so it was left alone.");
  }

  const where = { honorId: from.id };
  const data = { honorId: into.id };

  // Members' records. A person's current status is their latest record that isn't voided, so combining must not turn a
  // completed honor back into "in progress".
  const entries = await tx.memberHonorEntry.findMany({
    where: { honorId: { in: [from.id, into.id] } },
    select: { id: true, personId: true, honorId: true, organizationId: true, status: true, void: { select: { id: true } } },
    orderBy: { seq: "asc" },
  });
  const movingEntries = entries.filter((row) => row.honorId === from.id);
  for (const personId of new Set(movingEntries.map((row) => row.personId))) {
    const live = entries.filter((row) => row.personId === personId && !row.void);
    const completedBefore = [from.id, into.id].some((id) => live.filter((row) => row.honorId === id).at(-1)?.status === "COMPLETED");
    if (completedBefore && live.at(-1)?.status !== "COMPLETED") {
      throw refuse("A member has this completed under one and in progress under the other. Fix that member's record first.");
    }
  }

  // Patch orders and order-list lines only make sense on a standard honor; the others are never ordered.
  const needs = await tx.clubOrderNeed.findMany({ where: { sourceType: "HONOR", sourceId: { endsWith: `:${from.id}` } } });
  const lines = await tx.clubOrderHonorLine.findMany({ where });
  if ((needs.length || lines.length) && into.kind !== "STANDARD") {
    throw refuse("This entry is on a patch order list, and the conference can't order that honor's patch. Choose a standard honor.");
  }

  // Classes: the same rules as adding a class apply to the honor once both names are one.
  const links = await tx.honorOfferingHonor.findMany({ where: { honorId: { in: [from.id, into.id] } } });
  const offerings = links.length
    ? await tx.honorOffering.findMany({
      where: { id: { in: links.map((link) => link.offeringId) } },
      select: { id: true, eventId: true, span: true, sessionId: true, locationId: true, session: { select: { locationId: true } } },
    })
    : [];
  const slot = (id: string) => {
    const offering = offerings.find((row) => row.id === id)!;
    return { ...offering, locationId: offeringSiteId(offering), honorIds: [into.id] };
  };
  for (const link of links.filter((row) => row.honorId === from.id)) {
    const candidate = slot(link.offeringId);
    const others = links.filter((row) => row.honorId === into.id).map((row) => slot(row.offeringId))
      .filter((other) => other.eventId === candidate.eventId);
    if (others.some((other) => other.id === candidate.id) || classSlotConflict(candidate, others)) {
      throw refuse("Both are in classes that would clash once combined. Change one of those classes first.");
    }
  }

  // Printed certificates name the honor by id only, so they move too, voided ones included.
  const certificates = await tx.clubCertificate.findMany({ where: { kind: "HONOR", refId: from.id } });
  for (const certificate of certificates) {
    const activeKey = certificate.activeKey === null || certificate.personId === null
      ? certificate.activeKey
      : certificateActiveKey({
        organizationId: certificate.organizationId, personId: certificate.personId, kind: "HONOR",
        refId: into.id, completedOn: certificate.completedOn,
      });
    if (activeKey !== null && activeKey !== certificate.activeKey && await tx.clubCertificate.findUnique({ where: { activeKey }, select: { id: true } })) {
      throw refuse("A member has a certificate under both. Void one of those certificates first.");
    }
    await tx.clubCertificate.update({ where: { id: certificate.id }, data: { refId: into.id, activeKey } });
  }

  // Which rows move, by id, so the audit record can be used to check or reverse a combine.
  const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);
  const moved = {
    memberRecords: ids(movingEntries),
    certificates: ids(certificates),
    classes: links.filter((row) => row.honorId === from.id).map((row) => row.offeringId),
    prerequisites: ids(await tx.honorOfferingPrerequisite.findMany({ where, select: { id: true } })),
    completionLinks: ids(await tx.honorWeekendCompletionLink.findMany({ where, select: { id: true } })),
    supplyItems: ids(await tx.clubSupplyItem.findMany({ where, select: { id: true } })),
    eventTags: ids(await tx.eventTag.findMany({ where, select: { id: true } })),
    masterAwardGroups: (await tx.masterAwardRuleGroupHonor.findMany({ where, select: { groupId: true } })).map((row) => row.groupId),
    watches: ids(await tx.honorWatch.findMany({ where: { honorIds: { has: from.id } }, select: { id: true } })),
    orderNeeds: ids(needs),
    archiveRows: ids(await tx.clubHonorArchiveEntry.findMany({ where, select: { id: true } })),
    orderLines: lines.map((line) => ({ organizationId: line.organizationId, quantity: line.quantity })),
  };
  const deletedNeeds: Array<{ organizationId: string; personId: string; sourceId: string; status: string; itemId: string | null }> = [];

  await tx.memberHonorEntry.updateMany({ where, data });
  // Past-member archive: one line per name and honor, so a name already listed under the real honor keeps just that.
  const archived = await tx.clubHonorArchiveEntry.findMany({ where: { honorId: into.id }, select: { organizationId: true, nameKey: true } });
  if (archived.length > 0) await tx.clubHonorArchiveEntry.deleteMany({ where: { honorId: from.id, OR: archived } });
  await tx.clubHonorArchiveEntry.updateMany({ where, data });
  await tx.honorOfferingHonor.updateMany({ where, data });
  await tx.honorOffering.updateMany({ where, data });
  await tx.honorOfferingPrerequisite.updateMany({ where, data });
  await tx.honorWeekendCompletionLink.updateMany({ where, data });

  // One patch need per person and honor. Only a need nobody has ordered yet is ever removed.
  const dropNeed = async (need: (typeof needs)[number], keepId: string) => {
    deletedNeeds.push({ organizationId: need.organizationId, personId: need.personId, sourceId: need.sourceId, status: need.status, itemId: need.itemId });
    await tx.attendeeTagAssignment.updateMany({ where: { awardNeedId: need.id }, data: { awardNeedId: keepId } });
    if ((await tx.clubOrderNeed.deleteMany({ where: { id: need.id, status: "NEEDED" } })).count !== 1) {
      throw refuse("A patch order changed while combining. Try it again.");
    }
  };
  for (const need of needs) {
    const sourceId = `${need.personId}:${into.id}`;
    const other = await tx.clubOrderNeed.findUnique({ where: { sourceType_sourceId: { sourceType: "HONOR", sourceId } } });
    if (other && need.status !== "NEEDED" && other.status !== "NEEDED") {
      throw refuse("A member's patch is already ordered under both, so this entry is left as it is.");
    }
    if (other && need.status === "NEEDED") {
      await dropNeed(need, other.id);
      continue;
    }
    if (other) await dropNeed(other, need.id);
    await tx.clubOrderNeed.update({ where: { id: need.id }, data: { sourceId, sourceLabel: into.name } });
  }

  // Order-list lines: one per club and honor, so quantities add up.
  for (const line of lines) {
    const other = await tx.clubOrderHonorLine.findUnique({ where: { organizationId_honorId: { organizationId: line.organizationId, honorId: into.id } } });
    if (other) {
      await tx.clubOrderHonorLine.update({ where: { id: other.id }, data: { quantity: other.quantity + line.quantity } });
      await tx.clubOrderHonorLine.delete({ where: { id: line.id } });
    } else {
      await tx.clubOrderHonorLine.update({ where: { id: line.id }, data });
    }
  }

  // Master award groups: drop the entry where the real honor is already listed.
  const held = await tx.masterAwardRuleGroupHonor.findMany({ where: { honorId: into.id }, select: { groupId: true } });
  await tx.masterAwardRuleGroupHonor.deleteMany({ where: { honorId: from.id, groupId: { in: held.map((row) => row.groupId) } } });
  await tx.masterAwardRuleGroupHonor.updateMany({ where, data });

  await tx.clubSupplyItem.updateMany({ where, data });
  await tx.eventTag.updateMany({ where, data });
  for (const watch of await tx.honorWatch.findMany({ where: { honorIds: { has: from.id } }, select: { id: true, honorIds: true } })) {
    await tx.honorWatch.update({
      where: { id: watch.id },
      data: { honorIds: [...new Set(watch.honorIds.map((id) => (id === from.id ? into.id : id)))] },
    });
  }

  await tx.honor.delete({ where: { id: from.id } });
  await writeAuditLog({
    actorUserId,
    action: "HONOR_COMBINED",
    entityType: "Honor",
    entityId: into.id,
    summary: `Combined the class-list entry ${from.name} (${from.code}) into ${into.name} (${into.code}).`,
    metadata: {
      removed: {
        id: from.id, code: from.code, name: from.name, description: from.description, isActive: from.isActive,
        catalogNumber: from.catalogNumber, category: from.category, kind: from.kind,
      },
      moved,
      deletedNeeds,
    },
  }, tx);
}

/**
 * Runs one pair under the same locks the ordinary writers take (each person and honor, each club's orders). The writers
 * run at Read Committed, so this does too: every read after a lock sees what was committed before it was granted.
 */
async function combinePair(fromId: string, intoId: string, actorUserId: string) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await getPrisma().$transaction(async (tx) => {
        // Every club and person with something on the entry, and what they have on the real honor.
        const select = { personId: true, organizationId: true } as const;
        const rows = await tx.memberHonorEntry.findMany({ where: { honorId: fromId }, select });
        const orders = await tx.clubOrderNeed.findMany({ where: { sourceType: "HONOR", sourceId: { endsWith: `:${fromId}` } }, select });
        const people = [...new Set([...rows, ...orders].map((row) => row.personId))];
        const intoOrders = await tx.clubOrderNeed.findMany({
          where: { sourceType: "HONOR", sourceId: { in: people.map((personId) => `${personId}:${intoId}`) } }, select,
        });
        const lines = await tx.clubOrderHonorLine.findMany({ where: { honorId: { in: [fromId, intoId] } }, select: { organizationId: true } });
        for (const organizationId of [...new Set([...rows, ...orders, ...intoOrders, ...lines].map((row) => row.organizationId))].sort()) {
          await lockClubOrders(tx, organizationId);
        }
        // One fixed order, the same as the Honors Weekend write-back uses, so the two can't deadlock.
        const keys = people.flatMap((personId) => [fromId, intoId].map((honorId) => ({ personId, honorId })))
          .sort((a, b) => personHonorKey(a.personId, a.honorId).localeCompare(personHonorKey(b.personId, b.honorId)));
        for (const key of keys) await lockPersonHonor(tx, key.personId, key.honorId);
        await combineOne(tx, fromId, intoId, actorUserId);
      }, { timeout: 30_000 });
    } catch (error) {
      if (!isSerializationFailure(error) || attempt === 2) throw error;
      await pauseBeforeRetry(attempt);
    }
  }
}

export type CombineResult = { fromId: string; combined: boolean; message?: string };

/** Each pair is its own transaction, so one that can't be combined doesn't hold up the rest. */
export async function combineClassListEntries(pairs: ReadonlyArray<{ fromId: string; intoId: string }>, actorUserId: string) {
  const results: CombineResult[] = [];
  for (const { fromId, intoId } of pairs) {
    try {
      await combinePair(fromId, intoId, actorUserId);
      results.push({ fromId, combined: true });
    } catch (error) {
      if (error instanceof HonorConfigurationError) {
        results.push({ fromId, combined: false, message: error.message });
      } else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        results.push({ fromId, combined: false, message: "Both are in the same class or session. Remove one there first." });
      } else {
        logError("Combining an honor failed", error);
        results.push({ fromId, combined: false, message: "It could not be combined just now. Try it again." });
      }
    }
  }
  return { results, honors: await listHonors() };
}

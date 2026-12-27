import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { firstLinkedItemId } from "@/modules/club-orders/domain";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { lockClubOrders } from "@/modules/club-orders/repository";
import type { GridRecord } from "@/modules/honors/grid-import-domain";
import {
  actorAuditFields,
  activeRosterPersons,
  MemberHonorError,
  type MemberHonorActor,
  supersedeInProgressEntries,
  today,
  voidableEntrySelect,
  writeVoid,
} from "@/modules/honors/member-honor-repository";
import { SUPERSEDED_VOID_REASON } from "@/modules/honors/member-honor-domain";
import { honorNeedSourceId, syncHonorOrderNeeds } from "@/modules/honors/order-source";
import { lockPersonHonor, personHonorKey } from "@/modules/honors/person-honor-lock";

/**
 * Saving a club's honors spreadsheet. Every record is an ordinary append-only
 * honor entry with no completion date (the sheet holds none), all in one
 * transaction. A patch already in hand is recorded as handed out, so it does
 * not appear on the club's order list; a patch still to be ordered is left for
 * the order list's own sync. The audit row for the save names what it created,
 * which is what "Undo" reads.
 */

const IMPORTED = "CLUB_HONORS_IMPORTED";
const UNDONE = "CLUB_HONORS_IMPORT_UNDONE";
const TRANSACTION = { timeout: 120_000, maxWait: 10_000 };
const UNDO_REASON = "Spreadsheet import undone";

export type HonorsGridSaveResult = {
  batchId: string;
  added: number;
  /** Already on file, so no new entry was made. */
  skipped: number;
  /** Patches that were waiting to be ordered and are now marked as handed out. */
  markedInHand: number;
};

type ImportDetail = { batchId: string; added: number; entryIds: string[]; createdNeedIds: string[]; flippedNeedIds: string[] };

export async function saveHonorsGridImport(
  organizationId: string,
  records: readonly GridRecord[],
  actor: MemberHonorActor,
  now = new Date(),
): Promise<HonorsGridSaveResult> {
  const batchId = randomUUID();
  const attribution = "accountId" in actor ? { recordedByAccountId: actor.accountId } : { recordedByUserId: actor.userId };
  const who = actorAuditFields(actor);
  const note = `Imported from a spreadsheet on ${today(now)}.`;

  const result = await getPrisma().$transaction(async (tx) => {
    // The club's order lock first, then each person-and-honor in the one order every other writer uses.
    await lockClubOrders(tx, organizationId);
    const persons = await activeRosterPersons(tx, organizationId, [...new Set(records.map((record) => record.memberId))]);
    const honorIds = [...new Set(records.map((record) => record.honorId))];
    const honors = new Map((await tx.honor.findMany({ where: { id: { in: honorIds }, isActive: true }, select: { id: true, name: true, kind: true } })).map((honor) => [honor.id, honor]));
    if (honors.size !== honorIds.length) throw new MemberHonorError("HONOR_NOT_FOUND", "One of the honors could not be found. Check the spreadsheet again.");

    const rank = { HAS: 3, NEEDS: 2, IN_PROGRESS: 1 } as const;
    const unique = new Map<string, GridRecord & { personId: string; key: string }>();
    for (const record of records) {
      const personId = persons.get(record.memberId)!;
      const key = personHonorKey(personId, record.honorId);
      const earlier = unique.get(key);
      if (!earlier || rank[record.meaning] > rank[earlier.meaning]) unique.set(key, { ...record, personId, key });
    }
    const ordered = [...unique.values()].sort((a, b) => a.key.localeCompare(b.key));
    for (const record of ordered) await lockPersonHonor(tx, record.personId, record.honorId);

    const personIds = [...new Set(ordered.map((record) => record.personId))];
    const held = new Set<string>();
    const started = new Set<string>();
    // The latest entry that isn't voided is what counts, as on the Honors page and the order list.
    const seen = new Set<string>();
    for (const entry of await tx.memberHonorEntry.findMany({ where: { personId: { in: personIds }, honorId: { in: honorIds }, void: null }, orderBy: { seq: "desc" }, select: { personId: true, honorId: true, status: true } })) {
      const sourceId = honorNeedSourceId(entry.personId, entry.honorId);
      if (!seen.has(sourceId) && entry.status === "COMPLETED") held.add(sourceId);
      seen.add(sourceId);
      if (entry.status === "IN_PROGRESS") started.add(sourceId);
    }

    const entryIds: string[] = [];
    const inHand: Array<{ sourceId: string; personId: string; honorId: string }> = [];
    let skipped = 0;
    for (const record of ordered) {
      const sourceId = honorNeedSourceId(record.personId, record.honorId);
      const status = record.meaning === "IN_PROGRESS" ? "IN_PROGRESS" as const : "COMPLETED" as const;
      if (record.meaning === "HAS" && honors.get(record.honorId)!.kind === "STANDARD") inHand.push({ sourceId, personId: record.personId, honorId: record.honorId });
      if (held.has(sourceId) || (status === "IN_PROGRESS" && seen.has(sourceId))) {
        skipped += 1;
        continue;
      }
      const entry = await tx.memberHonorEntry.create({
        data: { personId: record.personId, honorId: record.honorId, status, completionDate: "", note, organizationId, ...attribution },
        select: { id: true, seq: true },
      });
      entryIds.push(entry.id);
      if (status === "COMPLETED" && started.has(sourceId)) {
        await supersedeInProgressEntries(tx, { personId: record.personId, honorId: record.honorId, organizationId, memberId: record.memberId }, entry, actor);
      }
      await writeAuditLog({
        ...who.actorFields,
        action: "MEMBER_HONOR_RECORDED",
        entityType: "MemberHonorEntry",
        entityId: entry.id,
        summary: `Recorded ${honors.get(record.honorId)!.name} as ${status === "COMPLETED" ? "completed" : "in progress"} for a club roster member.`,
        metadata: { organizationId, memberId: record.memberId, honorId: record.honorId, status, importBatchId: batchId, ...who.metadata },
      }, tx);
    }

    const { createdNeedIds, flippedNeedIds } = await markPatchesInHand(tx, organizationId, inHand, honors, now);
    const detail: ImportDetail = { batchId, added: entryIds.length, entryIds, createdNeedIds, flippedNeedIds };
    if (entryIds.length + createdNeedIds.length + flippedNeedIds.length > 0) {
      await writeAuditLog({
        ...who.actorFields,
        action: IMPORTED,
        entityType: "Organization",
        entityId: organizationId,
        summary: `Saved ${entryIds.length} honor record${entryIds.length === 1 ? "" : "s"} from a club spreadsheet.`,
        metadata: { organizationId, ...detail, ...who.metadata },
      }, tx);
    }
    return { batchId, added: entryIds.length, skipped, markedInHand: flippedNeedIds.length };
  }, TRANSACTION);

  // Puts the patches still to be ordered on the club's list now rather than on the next visit.
  await syncHonorOrderNeeds(organizationId, now);
  return result;
}

/** A patch the member already has: recorded as handed out, or moved there if it was waiting to be ordered. */
async function markPatchesInHand(
  tx: Prisma.TransactionClient,
  organizationId: string,
  inHand: ReadonlyArray<{ sourceId: string; personId: string; honorId: string }>,
  honors: ReadonlyMap<string, { name: string }>,
  now: Date,
) {
  if (inHand.length === 0) return { createdNeedIds: [] as string[], flippedNeedIds: [] as string[] };
  const existing = await tx.clubOrderNeed.findMany({
    where: { sourceType: "HONOR", sourceId: { in: inHand.map((need) => need.sourceId) } },
    select: { id: true, sourceId: true, status: true, personId: true, organizationId: true },
  });
  // Ordered, received and handed-out patches are left as they are. A waiting patch of another club is only taken
  // when the member is no longer active there, the same rule the order list uses to move one.
  const waiting = existing.filter((need) => need.status === "NEEDED");
  const elsewhere = waiting.filter((need) => need.organizationId !== organizationId);
  const activeThere = elsewhere.length === 0 ? [] : await tx.clubRosterMember.findMany({
    where: { status: "ACTIVE", clubYear: clubYearFor(now), OR: elsewhere.map((need) => ({ personId: need.personId, organizationId: need.organizationId })) },
    select: { personId: true, organizationId: true },
  });
  const kept = new Set(activeThere.map((member) => `${member.personId}:${member.organizationId}`));
  const flippedNeedIds = waiting.filter((need) => !kept.has(`${need.personId}:${need.organizationId}`)).map((need) => need.id);
  if (flippedNeedIds.length > 0) {
    await tx.clubOrderNeed.updateMany({ where: { id: { in: flippedNeedIds }, status: "NEEDED" }, data: { status: "AWARDED", organizationId } });
  }
  const onFile = new Set(existing.map((need) => need.sourceId));
  const missing = inHand.filter((need) => !onFile.has(need.sourceId));
  if (missing.length === 0) return { createdNeedIds: [], flippedNeedIds };
  const linked = new Map<string, Array<{ id: string }>>();
  for (const item of await tx.clubSupplyItem.findMany({ where: { honorId: { in: [...new Set(missing.map((need) => need.honorId))] } }, orderBy: { id: "asc" }, select: { id: true, honorId: true } })) {
    if (item.honorId) linked.set(item.honorId, [...(linked.get(item.honorId) ?? []), { id: item.id }]);
  }
  const created = await tx.clubOrderNeed.createManyAndReturn({
    data: missing.map((need) => ({
      organizationId,
      sourceType: "HONOR" as const,
      sourceId: need.sourceId,
      personId: need.personId,
      itemId: linked.has(need.honorId) ? firstLinkedItemId(linked.get(need.honorId)!) : null,
      sourceLabel: honors.get(need.honorId)!.name,
      status: "AWARDED" as const,
    })),
    skipDuplicates: true,
    select: { id: true },
  });
  return { createdNeedIds: created.map((need) => need.id), flippedNeedIds };
}

const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

function importDetail(metadata: Prisma.JsonValue | null): ImportDetail | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || typeof metadata.batchId !== "string") return null;
  return {
    batchId: metadata.batchId,
    added: typeof metadata.added === "number" ? metadata.added : 0,
    entryIds: strings(metadata.entryIds),
    createdNeedIds: strings(metadata.createdNeedIds),
    flippedNeedIds: strings(metadata.flippedNeedIds),
  };
}

async function importRows(db: Prisma.TransactionClient, organizationId: string) {
  const rows = await db.auditLog.findMany({
    where: { entityType: "Organization", entityId: organizationId, action: { in: [IMPORTED, UNDONE] } },
    orderBy: { createdAt: "desc" },
    select: { action: true, createdAt: true, metadata: true },
  });
  const undone = new Set(rows.filter((row) => row.action === UNDONE).map((row) => importDetail(row.metadata)?.batchId));
  return rows.flatMap((row) => {
    const detail = row.action === IMPORTED ? importDetail(row.metadata) : null;
    return detail ? [{ ...detail, savedAt: row.createdAt.toISOString(), undone: undone.has(detail.batchId) }] : [];
  });
}

export type HonorsGridImport = { batchId: string; savedAt: string; added: number; undone: boolean };

/** This club's spreadsheet saves, newest first. */
export async function listHonorsGridImports(organizationId: string): Promise<HonorsGridImport[]> {
  return (await importRows(getPrisma(), organizationId)).slice(0, 10).map(({ batchId, savedAt, added, undone }) => ({ batchId, savedAt, added, undone }));
}

/**
 * In-progress entries that the voided completions replaced (#790) come back, all at once. They are looked up from the
 * people's own superseded entries and each one's audit rows, both indexed, so a large save doesn't search the whole log.
 */
async function restoreReplaced(
  tx: Prisma.TransactionClient,
  entries: ReadonlyArray<{ personId: string; honorId: string }>,
  voidedIds: ReadonlySet<string>,
) {
  if (voidedIds.size === 0) return;
  const superseded = await tx.memberHonorEntry.findMany({
    where: {
      personId: { in: [...new Set(entries.map((entry) => entry.personId))] },
      honorId: { in: [...new Set(entries.map((entry) => entry.honorId))] },
      void: { reason: SUPERSEDED_VOID_REASON },
    },
    select: { id: true },
  });
  if (superseded.length === 0) return;
  const rows = await tx.auditLog.findMany({
    where: { entityType: "MemberHonorEntry", entityId: { in: superseded.map((entry) => entry.id) }, action: "MEMBER_HONOR_VOIDED" },
    select: { entityId: true, metadata: true },
  });
  const restore = rows.flatMap((row) => {
    const by = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata.supersededByEntryId : null;
    return row.entityId && typeof by === "string" && voidedIds.has(by) ? [row.entityId] : [];
  });
  if (restore.length > 0) await tx.memberHonorEntryVoid.deleteMany({ where: { entryId: { in: restore }, reason: SUPERSEDED_VOID_REASON } });
}

/**
 * Takes one spreadsheet save back: its entries are voided (never deleted), and
 * the patch records it made or moved are put back, and in-progress entries a
 * saved completion replaced come back. A patch already ordered stays ordered.
 */
export async function undoHonorsGridImport(organizationId: string, batchId: string, actor: MemberHonorActor, now = new Date()) {
  const who = actorAuditFields(actor);
  const voidedBy = "accountId" in actor ? { voidedByAccountId: actor.accountId } : { voidedByUserId: actor.userId };
  const result = await getPrisma().$transaction(async (tx) => {
    await lockClubOrders(tx, organizationId);
    const found = (await importRows(tx, organizationId)).find((row) => row.batchId === batchId);
    if (!found) throw new MemberHonorError("ENTRY_NOT_FOUND", "That spreadsheet save could not be found.");
    if (found.undone) throw new MemberHonorError("ENTRY_ALREADY_VOIDED", "That spreadsheet save has already been undone.");
    const select = { where: { id: { in: found.entryIds }, organizationId }, select: voidableEntrySelect };
    const keys = (await tx.memberHonorEntry.findMany(select)).map((entry) => ({ ...entry, key: personHonorKey(entry.personId, entry.honorId) }))
      .sort((a, b) => a.key.localeCompare(b.key));
    for (const entry of keys) await lockPersonHonor(tx, entry.personId, entry.honorId);
    // Read again under the locks: one may have been voided or removed by hand meanwhile.
    const voidedIds = new Set<string>();
    for (const entry of await tx.memberHonorEntry.findMany(select)) {
      if (entry.void) continue;
      await writeVoid(tx, entry, UNDO_REASON, voidedBy, { actorUserId: "userId" in actor ? actor.userId : undefined, metadata: { importBatchId: batchId, ...who.metadata } });
      voidedIds.add(entry.id);
    }
    await restoreReplaced(tx, keys, voidedIds);
    const voided = voidedIds.size;
    await tx.clubOrderNeed.deleteMany({ where: { id: { in: found.createdNeedIds }, status: "AWARDED", batchId: null } });
    await tx.clubOrderNeed.updateMany({ where: { id: { in: found.flippedNeedIds }, status: "AWARDED", batchId: null }, data: { status: "NEEDED" } });
    await writeAuditLog({
      ...who.actorFields,
      action: UNDONE,
      entityType: "Organization",
      entityId: organizationId,
      summary: `Undid a club honors spreadsheet save: ${voided} record${voided === 1 ? "" : "s"} voided.`,
      metadata: { organizationId, batchId, voided, ...who.metadata },
    }, tx);
    return { voided };
  }, TRANSACTION);
  await syncHonorOrderNeeds(organizationId, now);
  return result;
}

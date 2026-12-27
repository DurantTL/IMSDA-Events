import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { honorNeedSourceId } from "@/modules/honors/order-source";
import { lockPersonHonor, personHonorKey } from "@/modules/honors/person-honor-lock";
import {
  type ClubHonorsRow,
  type MemberHonorEntryRecord,
  SUPERSEDED_VOID_REASON,
  VOID_REASON_MAX,
  VOID_REASON_MIN,
  currentHonorsFromHistory,
  memberHonorEntryProblem,
  supersededInProgressEntryIds,
} from "@/modules/honors/member-honor-domain";
import type { BulkMemberHonorEntryInput, MemberHonorEntryInput } from "@/modules/honors/member-honor-schemas";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/domain";

/**
 * Member honor storage (#486). Every entry is append-only and keyed to the
 * durable `Person`, never to a `ClubRosterMember` row: club rosters are
 * recreated per club year (`clubYear`, #414's planned rollover) and a
 * transfer (#489) moves someone to a different `organizationId` roster row
 * entirely. Keying by `personId` instead means the record needs no copying
 * and no special-casing on either event — it is simply still there, found by
 * the same `personId`, wherever that person's current roster row points.
 *
 * `organizationId` on each entry only remembers which club recorded it, for
 * the audit trail; a person's full history is returned regardless of which
 * club (past or present) made each entry, matching #489's "honor history
 * follows the member" requirement.
 *
 * Recording an honor as Completed voids the person's in-progress entry for
 * it with a system reason (#790), through the same void row, so no duplicate
 * remains and history still shows it.
 *
 * A mistaken entry is voided, never deleted (#591): `MemberHonorEntryVoid` is
 * its own append-only row, and current status ignores voided entries.
 *
 * The one exception to append-only is removal: when a club removes someone
 * and their `Person` is deleted (`removeRosterMember`, ADR 0005 Addendum A
 * §6), that person's entries are deleted with it, in the same transaction.
 */

/** `actAsId` is only for a staff "act as" director (#442); staff recording an honor for an event recognition (#1683) have none. */
export type MemberHonorActor = { accountId: string } | { userId: string; actAsId?: string };

export type MemberHonorErrorCode =
  | "MEMBER_NOT_FOUND"
  | "HONOR_NOT_FOUND"
  | "ENTRY_INVALID"
  | "ENTRY_NOT_FOUND"
  | "VOID_NOT_ALLOWED"
  | "ENTRY_ALREADY_VOIDED"
  | "ENTRY_NOT_REMOVABLE";

export class MemberHonorError extends Error {
  constructor(public readonly code: MemberHonorErrorCode, message: string) {
    super(message);
    this.name = "MemberHonorError";
  }
}

/**
 * A bulk entry covers up to 500 members (the schema's cap), each one an entry
 * plus an audit row. Like the roster import (`ROSTER_IMPORT_TRANSACTION` in
 * the Sterling Volunteers repository), it gets an explicit window instead of Prisma's 5-second
 * interactive-transaction default.
 */
export const BULK_HONOR_TRANSACTION = { timeout: 60_000, maxWait: 10_000 };

export function actorAuditFields(actor: MemberHonorActor) {
  return {
    actorFields: "userId" in actor ? { actorUserId: actor.userId } : {},
    metadata: "accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : actor.actAsId ? { actAsId: actor.actAsId } : {},
  };
}

/** Today in the conference's time zone, so a US Central evening isn't already "tomorrow". */
export function today(now: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: CONFERENCE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Active roster members this club may record honors for, mapped to their durable person id. */
export async function activeRosterPersons(tx: Prisma.TransactionClient, organizationId: string, memberIds: readonly string[]) {
  const members = await tx.clubRosterMember.findMany({
    where: { id: { in: [...memberIds] }, organizationId, status: { not: "REMOVED" }, personId: { not: null } },
    select: { id: true, personId: true },
  });
  const byId = new Map(members.map((member) => [member.id, member.personId!]));
  const missing = memberIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new MemberHonorError("MEMBER_NOT_FOUND", "One of the selected people isn't on this club's roster.");
  }
  return byId;
}

/**
 * Records one honor entry per selected member, all in one transaction — the
 * bulk-entry action after a meeting (#486). A single-member edit is the same
 * call with one id. Every write is an append; nothing already on file is
 * ever changed or deleted. The one side effect is the supersede rule (#790):
 * a Completed entry voids this club's own in-progress entries for the honor
 * (a void row, never a deletion).
 *
 * The Honors Weekend write-back (`weekend-completion-repository.ts`) also
 * records COMPLETED entries but deliberately does not apply the supersede
 * rule: it is outside #790 and unchanged. Its completion is newer, so every
 * reader already hides the older in-progress entry.
 *
 * `options.beforeWrite` (requirement tracking, #1689) runs inside the same transaction, after the per-person-and-honor
 * lock is held and before the entry is written; it may throw to refuse the write. Only a Completed entry takes the lock,
 * so the hook is for Completed entries.
 *
 * Returns the entry created for each member (`memberId` to `entryId`), so a caller that
 * must be able to take its own entry back (an event recognition, #1683) can name it.
 */
export async function recordMemberHonorEntries(
  organizationId: string,
  memberIds: readonly string[],
  input: MemberHonorEntryInput | BulkMemberHonorEntryInput,
  actor: MemberHonorActor,
  now = new Date(),
  options: {
    beforeWrite?: (tx: Prisma.TransactionClient, personId: string) => Promise<void>;
    skipIfHeld?: boolean;
  } = {},
) {
  const problem = memberHonorEntryProblem(input, today(now));
  if (problem) throw new MemberHonorError("ENTRY_INVALID", problem);
  return getPrisma().$transaction(async (tx) => {
    const created: Array<{ memberId: string; entryId: string }> = [];
    const honor = await tx.honor.findUnique({ where: { id: input.honorId }, select: { id: true, name: true } });
    if (!honor) throw new MemberHonorError("HONOR_NOT_FOUND", "That honor could not be found.");
    const byMemberId = await activeRosterPersons(tx, organizationId, memberIds);
    const attribution = "accountId" in actor
      ? { recordedByAccountId: actor.accountId }
      : { recordedByUserId: actor.userId };
    // Locks are taken in one fixed order (the same sort the Honors Weekend
    // write-back uses), so two overlapping batches can never deadlock.
    const ordered = [...byMemberId].sort(([, a], [, b]) => personHonorKey(a, input.honorId).localeCompare(personHonorKey(b, input.honorId)));
    for (const [memberId, personId] of ordered) {
      // Same per-person-and-honor lock as the Honors Weekend write-back and the
      // manual voids, so two writers never both decide what is current.
      if (input.status === "COMPLETED") await lockPersonHonor(tx, personId, input.honorId);
      if (options.beforeWrite) await options.beforeWrite(tx, personId);
      // `skipIfHeld` (a recognition's honor, #1683): a person who already holds the honor as completed is left alone. Decided under the
      // lock, so two devices cannot both record it.
      if (options.skipIfHeld && input.status === "COMPLETED") {
        const held = await tx.memberHonorEntry.findFirst({ where: { personId, honorId: input.honorId, status: "COMPLETED", void: null }, select: { id: true } });
        if (held) continue;
      }
      const entry = await tx.memberHonorEntry.create({
        data: {
          personId,
          honorId: input.honorId,
          status: input.status,
          completionDate: input.status === "COMPLETED" ? input.completionDate : "",
          note: input.note,
          organizationId,
          ...attribution,
        },
        select: { id: true, seq: true },
      });
      created.push({ memberId, entryId: entry.id });
      const who = actorAuditFields(actor);
      if (input.status === "COMPLETED") {
        await supersedeInProgressEntries(tx, { personId, honorId: input.honorId, organizationId, memberId }, entry, actor);
      }
      // `tx`: the audit row commits or rolls back with the entry it describes.
      await writeAuditLog({
        ...who.actorFields,
        action: "MEMBER_HONOR_RECORDED",
        entityType: "MemberHonorEntry",
        entityId: entry.id,
        summary: `Recorded ${honor.name} as ${input.status === "COMPLETED" ? "completed" : "in progress"} for a club roster member.`,
        metadata: {
          organizationId,
          memberId,
          honorId: honor.id,
          status: input.status,
          ...who.metadata,
        },
      }, tx);
    }
    return created;
  }, BULK_HONOR_TRANSACTION);
}

/**
 * Records that someone downloaded a club's honors CSV (#486): which club,
 * which club year, and how many rows — never a name or an honor detail.
 */
export async function auditClubHonorsExport(
  organizationId: string,
  clubYear: string,
  rowCount: number,
  viewer: MemberHonorActor,
  readOnly: boolean,
) {
  const who = actorAuditFields(viewer);
  await writeAuditLog({
    ...who.actorFields,
    action: "CLUB_HONORS_EXPORTED",
    entityType: "Organization",
    entityId: organizationId,
    summary: "Exported a club's honors as CSV.",
    metadata: { organizationId, clubYear, rowCount, readOnly, ...who.metadata },
  });
}

function serializeHistoryEntry(
  entry: Prisma.MemberHonorEntryGetPayload<{
    select: {
      id: true;
      honorId: true;
      status: true;
      completionDate: true;
      note: true;
      createdAt: true;
      organizationId: true;
      honor: { select: { code: true; name: true } };
      recordedByAccount: { select: { displayName: true } };
      recordedByUser: { select: { displayName: true } };
      organization: { select: { name: true } };
      void: {
        select: {
          reason: true;
          createdAt: true;
          voidedByAccount: { select: { displayName: true } };
          voidedByUser: { select: { displayName: true } };
        };
      };
    };
  }>,
  removable = false,
): MemberHonorEntryRecord {
  return {
    id: entry.id,
    honorId: entry.honorId,
    honorCode: entry.honor.code,
    honorName: entry.honor.name,
    status: entry.status,
    completionDate: entry.completionDate,
    note: entry.note,
    recordedByName: entry.recordedByAccount?.displayName ?? entry.recordedByUser?.displayName ?? "Someone no longer on file",
    recordedAtOrganizationId: entry.organizationId,
    recordedAtOrganizationName: entry.organization.name,
    createdAt: entry.createdAt.toISOString(),
    removable,
    voided: entry.void
      ? {
        reason: entry.void.reason,
        voidedByName: entry.void.voidedByAccount?.displayName ?? entry.void.voidedByUser?.displayName ?? "Someone no longer on file",
        voidedAt: entry.void.createdAt.toISOString(),
      }
      : null,
  };
}

/**
 * Which of a person's entries can't be removed (#2163): any entry for an honor
 * that has a certificate (voided ones too, matched on person, kind and honor),
 * any entry a weekend class completion points at (deleting it would let the
 * write-back job record it again), and a Completed entry (voided or not) for an
 * honor whose patch request is already ordered, received or awarded when no
 * other non-voided Completed entry remains (like a printed certificate, it is
 * kept on record). Those can only be voided.
 */
async function entriesBlockedFromRemoval(
  client: Prisma.TransactionClient | ReturnType<typeof getPrisma>,
  personId: string,
  entries: Array<{ id: string; honorId: string; status: string; voided: boolean }>,
) {
  if (entries.length === 0) return new Set<string>();
  const honorIds = [...new Set(entries.map((entry) => entry.honorId))];
  const [certificates, links, orderedNeeds] = await Promise.all([
    client.clubCertificate.findMany({ where: { personId, kind: "HONOR", refId: { in: honorIds } }, select: { refId: true } }),
    client.honorWeekendCompletionLink.findMany({ where: { memberHonorEntryId: { in: entries.map((entry) => entry.id) } }, select: { memberHonorEntryId: true } }),
    client.clubOrderNeed.findMany({
      where: { sourceType: "HONOR", sourceId: { in: honorIds.map((honorId) => honorNeedSourceId(personId, honorId)) }, status: { not: "NEEDED" } },
      select: { sourceId: true },
    }),
  ]);
  const certified = new Set(certificates.map((row) => row.refId));
  const linked = new Set(links.map((row) => row.memberHonorEntryId));
  const ordered = new Set(orderedNeeds.map((row) => row.sourceId));
  const orderedHonorIds = honorIds.filter((honorId) => ordered.has(honorNeedSourceId(personId, honorId)));
  // Non-voided Completed entries per ordered honor: removing the only one would orphan the ordered request.
  const completedCount = new Map<string, number>();
  if (orderedHonorIds.length > 0) {
    const completed = await client.memberHonorEntry.findMany({
      where: { personId, honorId: { in: orderedHonorIds }, status: "COMPLETED", void: null },
      select: { honorId: true },
    });
    for (const row of completed) completedCount.set(row.honorId, (completedCount.get(row.honorId) ?? 0) + 1);
  }
  return new Set(entries.filter((entry) => certified.has(entry.honorId)
    || linked.has(entry.id)
    // A voided Completed entry isn't in the count, so it only stays when no valid completion is left.
    || (entry.status === "COMPLETED" && ordered.has(honorNeedSourceId(personId, entry.honorId)) && (completedCount.get(entry.honorId) ?? 0) <= (entry.voided ? 0 : 1))).map((entry) => entry.id));
}

/** Every entry ever recorded for this person, newest first, voided ones included (#591) — the append-only history behind the current status. */
export async function listMemberHonorHistory(organizationId: string, memberId: string) {
  const member = await getPrisma().clubRosterMember.findFirst({
    where: { id: memberId, organizationId, status: { not: "REMOVED" } },
    select: { personId: true, person: { select: { firstName: true, lastName: true } } },
  });
  if (!member || !member.personId) throw new MemberHonorError("MEMBER_NOT_FOUND", "That person isn't on this club's roster.");
  const entries = await getPrisma().memberHonorEntry.findMany({
    where: { personId: member.personId },
    orderBy: { seq: "desc" },
    select: {
      id: true, honorId: true, status: true, completionDate: true, note: true, createdAt: true,
      organizationId: true,
      honor: { select: { code: true, name: true } },
      recordedByAccount: { select: { displayName: true } },
      recordedByUser: { select: { displayName: true } },
      organization: { select: { name: true } },
      void: {
        select: {
          reason: true,
          createdAt: true,
          voidedByAccount: { select: { displayName: true } },
          voidedByUser: { select: { displayName: true } },
        },
      },
    },
  });
  const blocked = await entriesBlockedFromRemoval(getPrisma(), member.personId, entries.map((entry) => ({ id: entry.id, honorId: entry.honorId, status: entry.status, voided: Boolean(entry.void) })));
  const history = entries.map((entry) => serializeHistoryEntry(entry, !blocked.has(entry.id)));
  return {
    firstName: member.person?.firstName ?? "",
    lastName: member.person?.lastName ?? "",
    history,
    current: currentHonorsFromHistory(history),
  };
}

/**
 * Every active member on this year's roster with their current honors
 * (#486): the roster card and the club Honors page share this one read. Only
 * the latest entry per honor is returned per person — see
 * `currentHonorsFromHistory`.
 */
export async function listClubHonorsPage(organizationId: string, clubYear: string): Promise<ClubHonorsRow[]> {
  const members = await getPrisma().clubRosterMember.findMany({
    where: { organizationId, clubYear, status: "ACTIVE", personId: { not: null } },
    select: {
      id: true,
      classLevel: true,
      person: { select: { id: true, firstName: true, lastName: true } },
    },
  });
  const personIds = members.map((member) => member.person!.id);
  const entries = personIds.length === 0 ? [] : await getPrisma().memberHonorEntry.findMany({
    where: { personId: { in: personIds } },
    orderBy: { seq: "desc" },
    select: {
      personId: true, id: true, honorId: true, status: true, completionDate: true, note: true, createdAt: true,
      organizationId: true,
      honor: { select: { code: true, name: true } },
      recordedByAccount: { select: { displayName: true } },
      recordedByUser: { select: { displayName: true } },
      organization: { select: { name: true } },
      void: {
        select: {
          reason: true,
          createdAt: true,
          voidedByAccount: { select: { displayName: true } },
          voidedByUser: { select: { displayName: true } },
        },
      },
    },
  });
  const byPerson = new Map<string, typeof entries>();
  for (const entry of entries) {
    const list = byPerson.get(entry.personId) ?? [];
    list.push(entry);
    byPerson.set(entry.personId, list);
  }
  return members
    .map((member) => {
      const history = (byPerson.get(member.person!.id) ?? []).map((entry) => serializeHistoryEntry(entry));
      return {
        memberId: member.id,
        firstName: member.person?.firstName ?? "",
        lastName: member.person?.lastName ?? "",
        classLevel: member.classLevel,
        honors: currentHonorsFromHistory(history),
      };
    })
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName));
}

/** Voids one entry inside `tx`: the reason rules, the double-void check, the void row and its audit row. */
/**
 * Brings back the in-progress entries a Completed entry replaced (#790): they are found by the audit row written when
 * it replaced them, since the void row itself does not name it.
 */
export async function restoreSupersededBy(tx: Prisma.TransactionClient, entryId: string) {
  const replaced = await tx.auditLog.findMany({
    where: { action: "MEMBER_HONOR_VOIDED", entityType: "MemberHonorEntry", metadata: { path: ["supersededByEntryId"], equals: entryId } },
    select: { entityId: true },
  });
  const ids = replaced.map((row) => row.entityId).filter((id): id is string => Boolean(id));
  if (ids.length === 0) return 0;
  return (await tx.memberHonorEntryVoid.deleteMany({ where: { entryId: { in: ids }, reason: SUPERSEDED_VOID_REASON } })).count;
}

export async function writeVoid(
  tx: Prisma.TransactionClient,
  entry: { id: string; honorId: string; organizationId: string; honor: { name: string }; void: { id: string } | null },
  reason: string,
  attribution: { voidedByAccountId: string } | { voidedByUserId: string },
  audit: { actorUserId?: string; metadata: Prisma.InputJsonObject },
) {
  if (entry.void) throw new MemberHonorError("ENTRY_ALREADY_VOIDED", "This entry has already been voided.");
  const created = await tx.memberHonorEntryVoid.create({
    data: { entryId: entry.id, reason, ...attribution },
    select: { id: true },
  });
  // `tx`: the audit row commits or rolls back with the void it describes.
  await writeAuditLog({
    ...(audit.actorUserId ? { actorUserId: audit.actorUserId } : {}),
    action: "MEMBER_HONOR_VOIDED",
    entityType: "MemberHonorEntry",
    entityId: entry.id,
    summary: `Voided a ${entry.honor.name} honor entry for a club roster member.`,
    metadata: { organizationId: entry.organizationId, honorId: entry.honorId, voidId: created.id, ...audit.metadata },
  }, tx);
}

function validVoidReason(reason: string) {
  const trimmed = reason.trim();
  if (trimmed.length < VOID_REASON_MIN || trimmed.length > VOID_REASON_MAX) {
    throw new MemberHonorError("ENTRY_INVALID", `The reason must be ${VOID_REASON_MIN} to ${VOID_REASON_MAX} characters.`);
  }
  return trimmed;
}

/** The unique `entryId` catches two voids racing past the pre-check: also "already voided". */
async function runVoid(work: () => Promise<void>) {
  try {
    await work();
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "P2002") {
      throw new MemberHonorError("ENTRY_ALREADY_VOIDED", "This entry has already been voided.");
    }
    throw error;
  }
}

export const voidableEntrySelect = {
  id: true, honorId: true, organizationId: true, personId: true,
  honor: { select: { name: true } },
  void: { select: { id: true } },
} as const;

/**
 * Voids one honor entry (#591), for the club that recorded it. The void is its
 * own append-only row (`MemberHonorEntryVoid`); the entry is never changed or
 * deleted, and there is no un-void (record a new entry instead). The caller
 * has already checked the actor is a director or deputy of `organizationId`
 * (or staff acting as one); this re-checks the entry really is that club's,
 * for that club's member. A second void, including a racing one caught by the
 * unique `entryId`, is `ENTRY_ALREADY_VOIDED` (409).
 */
export async function voidMemberHonorEntry(
  organizationId: string,
  memberId: string,
  entryId: string,
  reason: string,
  actor: MemberHonorActor,
) {
  const trimmed = validVoidReason(reason);
  await runVoid(() => getPrisma().$transaction(async (tx) => {
    const member = await tx.clubRosterMember.findFirst({
      where: { id: memberId, organizationId, status: { not: "REMOVED" } },
      select: { personId: true },
    });
    if (!member?.personId) throw new MemberHonorError("MEMBER_NOT_FOUND", "That person isn't on this club's roster.");
    const found = await tx.memberHonorEntry.findFirst({
      where: { id: entryId, personId: member.personId },
      select: voidableEntrySelect,
    });
    if (!found) throw new MemberHonorError("ENTRY_NOT_FOUND", "That honor entry could not be found.");
    // The lock first, then the entry again: a Completed entry recorded at the
    // same moment may have just voided this one.
    await lockPersonHonor(tx, found.personId, found.honorId);
    const entry = await tx.memberHonorEntry.findFirst({ where: { id: entryId, personId: member.personId }, select: voidableEntrySelect });
    if (!entry) throw new MemberHonorError("ENTRY_NOT_FOUND", "That honor entry could not be found.");
    if (entry.organizationId !== organizationId) {
      throw new MemberHonorError("VOID_NOT_ALLOWED", "Only the club that recorded this entry can void it.");
    }
    const who = actorAuditFields(actor);
    await writeVoid(
      tx,
      entry,
      trimmed,
      "accountId" in actor ? { voidedByAccountId: actor.accountId } : { voidedByUserId: actor.userId },
      { actorUserId: "userId" in actor ? actor.userId : undefined, metadata: { memberId, ...who.metadata } },
    );
  }));
}

/**
 * Staff void (#591): a system administrator voids any honor entry by id, with
 * no recording-club or roster check, so an entry stays fixable after its club
 * is deactivated or no longer has the member. The caller has checked the
 * permission. Same transaction, audit row, reason rules and 409 on a double
 * void; attributed to `voidedByUserId`.
 */
export async function voidMemberHonorEntryAsStaff(entryId: string, reason: string, staffUserId: string) {
  const trimmed = validVoidReason(reason);
  await runVoid(() => getPrisma().$transaction(async (tx) => {
    const found = await tx.memberHonorEntry.findUnique({ where: { id: entryId }, select: voidableEntrySelect });
    if (!found) throw new MemberHonorError("ENTRY_NOT_FOUND", "That honor entry could not be found.");
    await lockPersonHonor(tx, found.personId, found.honorId);
    const entry = await tx.memberHonorEntry.findUnique({ where: { id: entryId }, select: voidableEntrySelect });
    if (!entry) throw new MemberHonorError("ENTRY_NOT_FOUND", "That honor entry could not be found.");
    await writeVoid(tx, entry, trimmed, { voidedByUserId: staffUserId }, { actorUserId: staffUserId, metadata: { staffVoid: true } });
  }));
}

const removableEntrySelect = {
  id: true, honorId: true, organizationId: true, personId: true, status: true, completionDate: true,
  honor: { select: { name: true } },
  void: { select: { id: true } },
} as const;

type RemovableEntry = Prisma.MemberHonorEntryGetPayload<{ select: typeof removableEntrySelect }>;

/**
 * Deletes one honor entry inside `tx` (#2163), for a mistake that should leave
 * nothing on the member's record. Refused (`ENTRY_NOT_REMOVABLE`) once a
 * certificate exists for this person and honor, or a weekend completion points
 * at the entry: those are voided instead. The void row, if any, goes with it
 * (cascade). No other entry is touched, and an in-progress entry a completion
 * replaced stays voided (there is no un-void). The audit row keeps ids, the
 * status and date, and who; no names.
 */
async function deleteEntry(
  tx: Prisma.TransactionClient,
  entry: RemovableEntry,
  audit: { actorUserId?: string; metadata: Prisma.InputJsonObject },
  options: { restoreSuperseded?: boolean } = {},
) {
  const blocked = await entriesBlockedFromRemoval(tx, entry.personId, [{ id: entry.id, honorId: entry.honorId, status: entry.status, voided: Boolean(entry.void) }]);
  if (blocked.has(entry.id)) {
    throw new MemberHonorError("ENTRY_NOT_REMOVABLE", "A certificate, weekend completion or ordered patch exists for this honor, so it can't be removed. Use Void instead.");
  }
  // Entries this one replaced (#790) are found by the audit row written when it replaced them: the void row itself does not name it.
  let restoredEntries = 0;
  if (options.restoreSuperseded) {
    restoredEntries = await restoreSupersededBy(tx, entry.id);
  }
  await tx.memberHonorEntry.delete({ where: { id: entry.id } });
  // The patch request follows the entry: with no non-voided Completed entry
  // left for this person and honor, a request still NEEDED is withdrawn (an
  // ordered one was refused above). Same rule the order list applies to a void.
  // Any deleted entry can matter: a voided Completed entry leaves the request
  // NEEDED until the next order-list sync, which never withdraws it once no
  // entry exists.
  let withdrawnRequests = 0;
  const remaining = await tx.memberHonorEntry.findMany({
    where: { personId: entry.personId, honorId: entry.honorId },
    select: { status: true, void: { select: { id: true } } },
  });
  if (!remaining.some((row) => row.status === "COMPLETED" && !row.void)) {
    const sourceId = honorNeedSourceId(entry.personId, entry.honorId);
    const withdrawn = await tx.clubOrderNeed.deleteMany({ where: { sourceType: "HONOR", sourceId, status: "NEEDED" } });
    withdrawnRequests = withdrawn.count;
    // An order committed between the check above and this delete: roll back.
    if (await tx.clubOrderNeed.count({ where: { sourceType: "HONOR", sourceId, status: { not: "NEEDED" } } }) > 0) {
      throw new MemberHonorError("ENTRY_NOT_REMOVABLE", "A certificate, weekend completion or ordered patch exists for this honor, so it can't be removed. Use Void instead.");
    }
  }
  await writeAuditLog({
    ...(audit.actorUserId ? { actorUserId: audit.actorUserId } : {}),
    action: "MEMBER_HONOR_REMOVED",
    entityType: "MemberHonorEntry",
    entityId: entry.id,
    summary: `Removed a ${entry.honor.name} honor entry from a club roster member's honors.`,
    metadata: {
      entryOrganizationId: entry.organizationId,
      personId: entry.personId,
      honorId: entry.honorId,
      status: entry.status,
      completionDate: entry.completionDate,
      wasVoided: Boolean(entry.void),
      withdrawnRequests,
      restoredEntries,
      ...audit.metadata,
    },
  }, tx);
  return { withdrawnRequests };
}

/**
 * Removes one honor entry (#2163) for the club that recorded it. The caller
 * has checked the actor is a director or deputy of `organizationId` (or staff
 * acting as one); this re-checks the entry is that club's, for that club's
 * member, and that no certificate exists (`ENTRY_NOT_REMOVABLE`, 409).
 * Returns how many not-yet-ordered patch requests were withdrawn.
 */
export async function removeMemberHonorEntry(organizationId: string, memberId: string, entryId: string, actor: MemberHonorActor, options: { restoreSuperseded?: boolean } = {}) {
  return getPrisma().$transaction(async (tx) => {
    const member = await tx.clubRosterMember.findFirst({
      where: { id: memberId, organizationId, status: { not: "REMOVED" } },
      select: { personId: true },
    });
    if (!member?.personId) throw new MemberHonorError("MEMBER_NOT_FOUND", "That person isn't on this club's roster.");
    const found = await tx.memberHonorEntry.findFirst({ where: { id: entryId, personId: member.personId }, select: removableEntrySelect });
    if (!found) throw new MemberHonorError("ENTRY_NOT_FOUND", "That honor entry could not be found.");
    await lockPersonHonor(tx, found.personId, found.honorId);
    const entry = await tx.memberHonorEntry.findFirst({ where: { id: entryId, personId: member.personId }, select: removableEntrySelect });
    if (!entry) throw new MemberHonorError("ENTRY_NOT_FOUND", "That honor entry could not be found.");
    if (entry.organizationId !== organizationId) {
      throw new MemberHonorError("VOID_NOT_ALLOWED", "Only the club that recorded this entry can remove it.");
    }
    const who = actorAuditFields(actor);
    return deleteEntry(tx, entry, { actorUserId: "userId" in actor ? actor.userId : undefined, metadata: { organizationId, memberId, ...who.metadata } }, options);
  });
}

/** Staff removal (#2163): by entry id, with no recording-club check, like the staff void. The caller has checked the permission. */
export async function removeMemberHonorEntryAsStaff(entryId: string, staffUserId: string) {
  return getPrisma().$transaction(async (tx) => {
    const found = await tx.memberHonorEntry.findUnique({ where: { id: entryId }, select: removableEntrySelect });
    if (!found) throw new MemberHonorError("ENTRY_NOT_FOUND", "That honor entry could not be found.");
    await lockPersonHonor(tx, found.personId, found.honorId);
    const entry = await tx.memberHonorEntry.findUnique({ where: { id: entryId }, select: removableEntrySelect });
    if (!entry) throw new MemberHonorError("ENTRY_NOT_FOUND", "That honor entry could not be found.");
    return deleteEntry(tx, entry, { actorUserId: staffUserId, metadata: { organizationId: entry.organizationId, staffRemove: true } });
  });
}

/**
 * A Completed entry replaces the recording club's own in-progress entry for
 * that honor (#790) by voiding it with a system reason, inside the recording
 * transaction. Nothing is deleted: it is the ordinary void row and audit
 * entry, attributed to whoever recorded the completion. Only the recording
 * club's entries are touched; another club's in-progress entry stays as it
 * is, and every reader already hides it behind the newer completion.
 *
 * Voiding the completion later does not bring a superseded entry back (there
 * is no un-void); the director records In progress again. Removing it can:
 * `removeMemberHonorEntry` with `restoreSuperseded` (a recognition's undo, #1683).
 */
export async function supersedeInProgressEntries(
  tx: Prisma.TransactionClient,
  target: { personId: string; honorId: string; organizationId: string; memberId: string },
  completed: { id: string; seq: number },
  actor: MemberHonorActor,
) {
  const prior = await tx.memberHonorEntry.findMany({
    where: { personId: target.personId, honorId: target.honorId, organizationId: target.organizationId, seq: { lt: completed.seq } },
    orderBy: { seq: "desc" },
    select: { id: true, status: true, honorId: true, organizationId: true, honor: { select: { name: true } }, void: { select: { id: true } } },
  });
  const superseded = new Set(supersededInProgressEntryIds(prior.map((entry) => ({ id: entry.id, status: entry.status, voided: Boolean(entry.void) }))));
  const who = actorAuditFields(actor);
  const voidedBy = "accountId" in actor ? { voidedByAccountId: actor.accountId } : { voidedByUserId: actor.userId };
  for (const entry of prior.filter((row) => superseded.has(row.id))) {
    // Manual voids take the same lock, so a clash here is a race that slipped
    // past it: report it as a clean 409 instead of a 500.
    await runVoid(() => writeVoid(tx, entry, SUPERSEDED_VOID_REASON, voidedBy, {
      actorUserId: "userId" in actor ? actor.userId : undefined,
      metadata: {
        superseded: true,
        supersededByEntryId: completed.id,
        supersededAtOrganizationId: target.organizationId,
        memberId: target.memberId,
        ...who.metadata,
      },
    }));
  }
}

/** Every active honor in the catalog, for the Honors page's picker and filter. */
export async function listActiveHonorOptions() {
  const honors = await getPrisma().honor.findMany({
    where: { isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, code: true, name: true, catalogNumber: true, approvalAuthority: true, kind: true },
  });
  return honors;
}

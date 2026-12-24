import "server-only";

import { hasOwnClubsAdministratorGrant } from "@/modules/access/club-event-access";
import { getPrisma } from "@/lib/prisma";
import { DataKeyUnavailableError, isSealedDataLocked } from "@/lib/secret-box";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { AccessDeniedError } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { requireHealthPrivacyAcknowledgment } from "@/modules/health-records/acknowledgment";
import { activeGrantsFor, breakGlassRequired, idShaped, recordBreakGlassUse, type BreakGlassUseKind } from "@/modules/health-records/break-glass";
import { openSnapshotField } from "@/modules/health-records/crypto";
import { healthAuditActor, isHealthFieldKey, type HealthViewer } from "@/modules/health-records/domain";
import { HEALTH_NOT_FOUND_MESSAGE, HealthRecordError } from "@/modules/health-records/errors";
import { healthRecordsEnabled, requireHealthRecordsEnabled } from "@/modules/health-records/flag";
import { ANSWER_RETENTION_REPORT_ACTION, healthAnswerRetentionLiveRequested, type AnswerCounts, type AnswerRetentionReportView } from "@/modules/health-records/answer-retention-rules";
import { HOLD_APPROVER_NAME_MAX, HOLD_APPROVER_NAME_MIN } from "@/modules/health-records/hold-approver";
import { HEALTH_RETENTION_SETTINGS_ID, loadHealthRetentionPeriods } from "@/modules/health-records/retention-settings";
import {
  HEALTH_RETENTION_BOUNDS,
  HEALTH_RETENTION_PERIOD_KEYS,
  HEALTH_SNAPSHOT_BREAK_GLASS_HOURS,
  HEALTH_SNAPSHOT_REASON_MAX,
  HEALTH_SNAPSHOT_REASON_MIN,
  invalidRetentionPeriods,
  loweredRetentionPeriods,
  type HealthRetentionPeriods,
} from "@/modules/health-records/snapshot-retention";

/**
 * Break-glass is ONE mechanism for a person's live health record and their sealed copies (#929): one grant per
 * person, one administrator, a typed reason, 24 hours, covers both. The shared pieces are in `break-glass.ts`; the
 * live record's gate is in `repository.ts`. Both apply only while HEALTH_RECORDS_ENABLED is on.
 *
 * Who may open or hold sealed per-event copies (#924). Only a system
 * administrator, and only through break-glass: a typed reason, 24 hours, every
 * use audited. A director, deputy, Registrar, Area Coordinator or the event
 * health role never reaches a copy, whatever else they may see. Audit rows hold
 * ids, counts, dates and the typed reasons: never a health value.
 *
 * Opening a copy and starting break-glass are behind HEALTH_RECORDS_ENABLED. The legal holds (place, lift, list)
 * and the break-glass review list are not: they stay available to system administrators with the flag off, so a
 * hold can always be placed before a deletion.
 */

const HOUR_MS = 60 * 60 * 1000;

/** A typed reason: trimmed, control characters removed, within bounds. */
export function parseSnapshotReason(raw: unknown) {
  const reason = typeof raw === "string" ? raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim() : "";
  if (reason.length < HEALTH_SNAPSHOT_REASON_MIN) {
    throw new HealthRecordError("VALIDATION_FAILED", `Type a reason of at least ${HEALTH_SNAPSHOT_REASON_MIN} characters.`, [{ field: "reason", message: "A reason is required." }]);
  }
  if (reason.length > HEALTH_SNAPSHOT_REASON_MAX) {
    throw new HealthRecordError("VALIDATION_FAILED", `Keep the reason to ${HEALTH_SNAPSHOT_REASON_MAX} characters or fewer.`, [{ field: "reason", message: "The reason is too long." }]);
  }
  return reason;
}

/** The name of the person who gave legal approval to lift a hold (#2140): free text, trimmed, control characters removed, bounded. */
export function parseHoldApproverName(raw: unknown) {
  const name = typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (name.length < HOLD_APPROVER_NAME_MIN) {
    throw new HealthRecordError("VALIDATION_FAILED", "Type the name of the person who gave legal approval to lift this hold.", [{ field: "approvedBy", message: "The approver's name is required." }]);
  }
  if (name.length > HOLD_APPROVER_NAME_MAX) {
    throw new HealthRecordError("VALIDATION_FAILED", `Keep the name to ${HOLD_APPROVER_NAME_MAX} characters or fewer.`, [{ field: "approvedBy", message: "The name is too long." }]);
  }
  return name;
}

type SystemAdmin = Extract<HealthViewer, { kind: "SYSTEM_ADMIN" }>;

/** Records a refused attempt. Never throws; who by kind and id only, what was attempted, never a value. */
async function auditRefusal(actorUserId: string | undefined, metadata: Record<string, unknown>, attempted: string, targetId: string | null) {
  try {
    await writeAuditLog({
      actorUserId,
      action: "HEALTH_SNAPSHOT_ACCESS_REFUSED",
      entityType: "HealthRecordSnapshot",
      entityId: targetId ? idShaped(targetId) : "none",
      summary: "A request for a sealed health copy was refused.",
      metadata: { ...metadata, attempted },
    });
  } catch (error) {
    const action = "Auditing a refused sealed health copy request failed";
    logError(action, error);
  }
}

/**
 * Refuses anyone but a system administrator, auditing the refusal. `flagOptional` is for the hold routes and the
 * review list, which work with HEALTH_RECORDS_ENABLED off.
 */
async function requireSystemAdmin(viewer: HealthViewer, attempted: string, targetId: string | null, options: { flagOptional?: boolean } = {}): Promise<SystemAdmin> {
  if (!options.flagOptional) requireHealthRecordsEnabled();
  // A Clubs Administrator (#1225) may open sealed copies and use break-glass like a system administrator; holds stay system-only.
  const clubsMayDo = ["BREAK_GLASS_START", "VIEW_SEALED_COPIES", "LIST_BREAK_GLASS"].includes(attempted);
  if (viewer.kind === "SYSTEM_ADMIN" && (!viewer.viaClubsAdministrator || clubsMayDo)) return viewer;
  const who = healthAuditActor(viewer);
  await auditRefusal(who.actorUserId, { ...who.metadata, reason: "NOT_SYSTEM_ADMIN" }, attempted, targetId);
  throw new HealthRecordError("FORBIDDEN", "Sealed health copies can be opened only by a system administrator, with break-glass.");
}

/**
 * The staff routes' first step, before any body is read: who is asking, and is it a system administrator. Sealed
 * copies are for system administrators only, so anyone else is refused here, and a signed-in staff identity
 * is audited (a user with the health permission as that role; a signed-in user without it as no permission). An
 * unauthenticated request is a 401 and cannot be attributed, so it is not audited. With the flag off (`flagOptional`
 * routes only) anyone but a system administrator gets the unknown-route answer and nothing is audited.
 */
export async function requireSnapshotAdminViewer(attempted: string, targetId: string | null, options: { flagOptional?: boolean; allowClubsAdministrator?: boolean } = {}): Promise<SystemAdmin> {
  const flagOn = healthRecordsEnabled();
  if (!flagOn && !options.flagOptional) requireHealthRecordsEnabled();
  const { user } = await getCurrentSession();
  if (!flagOn) {
    if (user?.globalRole === "SYSTEM_ADMIN") return { kind: "SYSTEM_ADMIN", userId: user.id };
    throw new HealthRecordError("NOT_FOUND", HEALTH_NOT_FOUND_MESSAGE);
  }
  if (!user) throw new AccessDeniedError("Authentication is required.", 401, "AUTHENTICATION_REQUIRED");
  if (user.globalRole === "SYSTEM_ADMIN") return { kind: "SYSTEM_ADMIN", userId: user.id };
  // Viewing sealed copies and break-glass are open to an active Clubs Administrator (#1225); holds stay system-only.
  if (options.allowClubsAdministrator && await hasOwnClubsAdministratorGrant(user.id)) return { kind: "SYSTEM_ADMIN", userId: user.id, viaClubsAdministrator: true };
  const memberships = await getPrisma().eventMembership.findMany({
    where: { userId: user.id, status: "ACTIVE", permissions: { has: "VIEW_HEALTH_INFORMATION" } },
    select: { permissions: true },
  });
  const hasHealthRole = memberships.some((membership) => membership.permissions.includes("VIEW_HEALTH_INFORMATION"));
  await auditRefusal(user.id, { viewerKind: hasHealthRole ? "HEALTH_ROLE" : "STAFF_NO_HEALTH_PERMISSION", reason: "NOT_SYSTEM_ADMIN" }, attempted, targetId);
  throw new HealthRecordError("FORBIDDEN", "Sealed health copies can be opened only by a system administrator, with break-glass.");
}

async function snapshotCountForPerson(personId: string) {
  return getPrisma().healthRecordSnapshot.count({ where: { personId } });
}

/** Live records held for a person (a person can have one per club). A count, never a value. */
async function liveRecordCountForPerson(personId: string) {
  return getPrisma().healthRecord.count({ where: { rosterMember: { personId } } });
}

/**
 * Break-glass: a system administrator types a reason and gets 24 hours of
 * access to one person's live health record and sealed copies (#929). Audited with the grant id, the person,
 * the counts, the expiry and the reason. The one-time privacy
 * acknowledgment applies first. The person must have a live record or a sealed copy.
 */
export async function startSnapshotBreakGlass(viewer: HealthViewer, input: { personId: string; reason: unknown }, now = new Date()) {
  const admin = await requireSystemAdmin(viewer, "BREAK_GLASS_START", input.personId);
  await requireHealthPrivacyAcknowledgment(admin);
  const reason = parseSnapshotReason(input.reason);
  const [snapshotCount, liveRecordCount] = await Promise.all([snapshotCountForPerson(input.personId), liveRecordCountForPerson(input.personId)]);
  // One answer for a person with nothing on file and for one that does not exist.
  if (snapshotCount === 0 && liveRecordCount === 0) throw new HealthRecordError("MEMBER_NOT_FOUND", "No health record or sealed health copy was found for that person.");
  const expiresAt = new Date(now.getTime() + HEALTH_SNAPSHOT_BREAK_GLASS_HOURS * HOUR_MS);
  const prisma = getPrisma();
  const grant = await prisma.$transaction(async (tx) => {
    const created = await tx.healthSnapshotBreakGlass.create({
      data: { userId: admin.userId, personId: input.personId, reason, createdAt: now, expiresAt },
      select: { id: true },
    });
    await writeAuditLog({
      actorUserId: admin.userId,
      action: "HEALTH_SNAPSHOT_BREAK_GLASS_STARTED",
      entityType: "HealthSnapshotBreakGlass",
      entityId: created.id,
      summary: "Started break-glass access to a person's live health record and sealed health copies.",
      metadata: { ...healthAuditActor(admin).metadata, personId: input.personId, snapshotCount, liveRecordCount, covers: ["LIVE_RECORD", "SEALED_COPIES"], reason, expiresAt: expiresAt.toISOString(), hours: HEALTH_SNAPSHOT_BREAK_GLASS_HOURS },
    }, tx);
    return created;
  });
  return { grantId: grant.id, expiresAt, snapshotCount, liveRecordCount };
}

export type SealedSnapshotView = {
  id: string;
  eventId: string;
  eventName: string;
  eventDate: string;
  trigger: "CHECK_IN" | "EVENT_START";
  takenAt: Date;
  consentVersion: string | null;
  signedOn: string | null;
  expiresAt: Date;
  /** Opened values, keyed by field. */
  values: Record<string, unknown>;
};

/**
 * Opens a person's sealed copies. Needs a system administrator with an
 * unexpired break-glass grant for that person. The view is audited (ids and
 * counts) before any value is decrypted; a refusal is audited too. A locked refusal (the personal-data key is not loaded)
 * is neither a view nor an access refusal: it writes nothing, records no break-glass use and shows no value (#1652).
 */
export async function viewSealedSnapshots(viewer: HealthViewer, personId: string, now = new Date()): Promise<{ grantId: string; snapshots: SealedSnapshotView[] }> {
  const admin = await requireSystemAdmin(viewer, "VIEW_SEALED_COPIES", personId);
  await requireHealthPrivacyAcknowledgment(admin);
  const prisma = getPrisma();
  const grantId = (await activeGrantsFor(admin, [personId], now)).get(personId);
  if (!grantId) {
    await auditRefusal(admin.userId, { ...healthAuditActor(admin).metadata, reason: "BREAK_GLASS_REQUIRED" }, "VIEW_SEALED_COPIES", personId);
    throw breakGlassRequired();
  }
  const grant = { id: grantId };
  const rows = await prisma.healthRecordSnapshot.findMany({
    where: { personId },
    orderBy: { takenAt: "asc" },
    select: {
      id: true,
      eventId: true,
      eventDate: true,
      trigger: true,
      takenAt: true,
      consentVersion: true,
      signedOn: true,
      expiresAt: true,
      fieldCount: true,
      event: { select: { name: true } },
      fields: { select: { fieldKey: true, sealedValue: true } },
    },
  });
  // A copy whose key is not loaded is refused before anything is recorded, as for the live record: no break-glass use
  // and no view entry for copies that could not be shown.
  if (rows.some((row) => row.fields.some((field) => isHealthFieldKey(field.fieldKey) && isSealedDataLocked(field.sealedValue)))) {
    throw new DataKeyUnavailableError("The sealed health copies are locked because the personal-data key is not loaded right now.");
  }
  const kind: BreakGlassUseKind = "SEALED_COPIES";
  await prisma.$transaction(async (tx) => {
    await recordBreakGlassUse(tx, { grantId: grant.id, userId: admin.userId, personId, kind });
    await writeAuditLog({
      actorUserId: admin.userId,
      action: "HEALTH_SNAPSHOT_VIEWED",
      entityType: "HealthRecordSnapshot",
      entityId: personId,
      summary: "Opened a person's sealed health copies through break-glass.",
      metadata: {
        ...healthAuditActor(admin).metadata,
        grantId: grant.id,
        personId,
        snapshotIds: rows.map((row) => row.id),
        snapshotCount: rows.length,
        fieldCount: rows.reduce((sum, row) => sum + row.fieldCount, 0),
      },
    }, tx);
  });
  const snapshots = rows.map((row) => {
    const values: Record<string, unknown> = {};
    for (const field of row.fields) {
      if (isHealthFieldKey(field.fieldKey)) values[field.fieldKey] = openSnapshotField(row.id, field.fieldKey, field.sealedValue);
    }
    return {
      id: row.id,
      eventId: row.eventId,
      eventName: row.event.name,
      eventDate: row.eventDate,
      trigger: row.trigger,
      takenAt: row.takenAt,
      consentVersion: row.consentVersion,
      signedOn: row.signedOn,
      expiresAt: row.expiresAt,
      values,
    };
  });
  return { grantId: grant.id, snapshots };
}

// ---------------------------------------------------------------------------
// Legal holds.

export type SnapshotHoldTarget = { scope: "PERSON"; personId: string } | { scope: "EVENT"; eventId: string };

/**
 * Places a legal hold on a person's snapshots or an event's snapshots. A
 * system administrator only; a reason is required; audited with the target, the
 * reason and the number of copies covered. Placing a hold that is already
 * active changes nothing and returns it.
 */
export async function placeSnapshotHold(viewer: HealthViewer, target: SnapshotHoldTarget, rawReason: unknown, now = new Date()) {
  const admin = await requireSystemAdmin(viewer, "PLACE_HOLD", target.scope === "PERSON" ? target.personId : target.eventId, { flagOptional: true });
  const reason = parseSnapshotReason(rawReason);
  const prisma = getPrisma();
  const covered = await prisma.healthRecordSnapshot.count({ where: target.scope === "PERSON" ? { personId: target.personId } : { eventId: target.eventId } });
  const targetWhere = target.scope === "PERSON" ? { personId: target.personId } : { eventId: target.eventId };
  const exists = target.scope === "PERSON"
    ? await prisma.person.findUnique({ where: { id: target.personId }, select: { id: true } })
    : await prisma.event.findUnique({ where: { id: target.eventId }, select: { id: true } });
  if (!exists) throw new HealthRecordError("MEMBER_NOT_FOUND", "That person or event could not be found.");
  const findActive = () => prisma.healthSnapshotHold.findFirst({ where: { scope: target.scope, liftedAt: null, ...targetWhere }, select: { id: true } });
  try {
    return await prisma.$transaction(async (tx) => {
      const active = await tx.healthSnapshotHold.findFirst({ where: { scope: target.scope, liftedAt: null, ...targetWhere }, select: { id: true } });
      if (active) return { holdId: active.id, alreadyHeld: true, snapshotsCovered: covered };
      const hold = await tx.healthSnapshotHold.create({
        data: { scope: target.scope, ...targetWhere, reason, placedByUserId: admin.userId, placedAt: now },
        select: { id: true },
      });
      await writeAuditLog({
        actorUserId: admin.userId,
        action: "HEALTH_SNAPSHOT_HOLD_PLACED",
        entityType: "HealthSnapshotHold",
        entityId: hold.id,
        summary: "Placed a legal hold on sealed health copies.",
        metadata: { ...healthAuditActor(admin).metadata, scope: target.scope, ...targetWhere, reason, snapshotsCovered: covered },
      }, tx);
      return { holdId: hold.id, alreadyHeld: false, snapshotsCovered: covered };
    });
  } catch (error) {
    // Two holds placed at once: the database allows one active hold per target, so the loser hits the unique index and gets the winner's.
    if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002") {
      const existing = await findActive();
      if (existing) return { holdId: existing.id, alreadyHeld: true, snapshotsCovered: covered };
    }
    throw error;
  }
}

/**
 * Lifts a hold, with a reason and the name of the person who gave legal approval (typed here, since the conference has
 * not named a standing approver). Both are stored on the hold and audited. A hold already lifted is not found. A hold
 * covers sealed copies and health-type form answers alike; lifting it only stops protecting them. It deletes nothing.
 */
export async function liftSnapshotHold(viewer: HealthViewer, holdId: string, rawReason: unknown, rawApprover: unknown, now = new Date()) {
  const admin = await requireSystemAdmin(viewer, "LIFT_HOLD", holdId, { flagOptional: true });
  const reason = parseSnapshotReason(rawReason);
  const approvedBy = parseHoldApproverName(rawApprover);
  return getPrisma().$transaction(async (tx) => {
    const claimed = await tx.healthSnapshotHold.updateMany({
      where: { id: holdId, liftedAt: null },
      data: { liftedAt: now, liftedByUserId: admin.userId, liftReason: reason, liftApprovedBy: approvedBy },
    });
    if (claimed.count !== 1) throw new HealthRecordError("NOT_FOUND", "That hold could not be found, or it was already lifted.");
    const hold = await tx.healthSnapshotHold.findUniqueOrThrow({ where: { id: holdId }, select: { scope: true, personId: true, eventId: true } });
    await writeAuditLog({
      actorUserId: admin.userId,
      action: "HEALTH_SNAPSHOT_HOLD_LIFTED",
      entityType: "HealthSnapshotHold",
      entityId: holdId,
      summary: "Lifted a legal hold on sealed health copies.",
      metadata: { ...healthAuditActor(admin).metadata, scope: hold.scope, personId: hold.personId, eventId: hold.eventId, reason, approvedBy },
    }, tx);
    return { holdId };
  });
}

/** The holds, active first, with how many copies each covers. Ids, reasons, dates and counts only. */
export async function listSnapshotHolds(viewer: HealthViewer) {
  await requireSystemAdmin(viewer, "LIST_HOLDS", null, { flagOptional: true });
  const prisma = getPrisma();
  const holds = await prisma.healthSnapshotHold.findMany({ orderBy: [{ liftedAt: { sort: "asc", nulls: "first" } }, { placedAt: "desc" }], take: 200 });
  const results = [];
  for (const hold of holds) {
    const covered = await prisma.healthRecordSnapshot.count({ where: hold.scope === "PERSON" ? { personId: hold.personId ?? "" } : { eventId: hold.eventId ?? "" } });
    results.push({
      id: hold.id,
      scope: hold.scope,
      personId: hold.personId,
      eventId: hold.eventId,
      reason: hold.reason,
      placedAt: hold.placedAt,
      liftedAt: hold.liftedAt,
      liftReason: hold.liftReason,
      liftApprovedBy: hold.liftApprovedBy,
      snapshotsCovered: covered,
    });
  }
  return results;
}

/**
 * The break-glass grants, newest first, for the Communication Director's monthly review: who, when, why, whose
 * record and until when, and how the grant was used (#929): a count and the last time for each kind of use (the live
 * record, the sealed copies). Ids, dates, kinds, counts and the typed reason
 * only: never a health value. System administrators only, and
 * available with HEALTH_RECORDS_ENABLED off. The listing is itself audited (a count).
 */
export async function listSnapshotBreakGlassGrants(viewer: HealthViewer, options: { limit?: number } = {}) {
  const admin = await requireSystemAdmin(viewer, "LIST_BREAK_GLASS", null, { flagOptional: true });
  const take = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const prisma = getPrisma();
  const grants = await prisma.healthSnapshotBreakGlass.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
    select: { id: true, userId: true, personId: true, reason: true, createdAt: true, expiresAt: true, user: { select: { displayName: true } } },
  });
  const usage = grants.length === 0 ? [] : await prisma.healthBreakGlassUse.groupBy({
    by: ["grantId", "kind"],
    where: { grantId: { in: grants.map((grant) => grant.id) } },
    _count: { _all: true },
    _max: { createdAt: true },
  });
  await writeAuditLog({
    actorUserId: admin.userId,
    action: "HEALTH_SNAPSHOT_BREAK_GLASS_LISTED",
    entityType: "HealthSnapshotBreakGlass",
    entityId: "list",
    summary: "Listed break-glass grants for health records and sealed copies.",
    metadata: { ...healthAuditActor(admin).metadata, grantCount: grants.length },
  });
  return grants.map((grant) => {
    const rows = usage.filter((row) => row.grantId === grant.id);
    const byKind: Partial<Record<BreakGlassUseKind, number>> = {};
    let lastUsedAt: Date | null = null;
    for (const row of rows) {
      byKind[row.kind] = row._count._all;
      if (row._max.createdAt && (!lastUsedAt || row._max.createdAt > lastUsedAt)) lastUsedAt = row._max.createdAt;
    }
    return {
      id: grant.id,
      userId: grant.userId,
      userDisplayName: grant.user?.displayName ?? null,
      personId: grant.personId,
      reason: grant.reason,
      grantedAt: grant.createdAt,
      expiresAt: grant.expiresAt,
      uses: { total: rows.reduce((sum, row) => sum + row._count._all, 0), lastUsedAt, byKind },
    };
  });
}

// ---------------------------------------------------------------------------
// Retention periods (#2139).

/** The live retention periods, for the system administrator page. System administrators only; works with the health records switch off. */
export async function viewRetentionSettings(viewer: HealthViewer): Promise<HealthRetentionPeriods> {
  await requireSystemAdmin(viewer, "VIEW_RETENTION_SETTINGS", null, { flagOptional: true });
  return loadHealthRetentionPeriods(getPrisma());
}

/**
 * Saves the retention periods. A system administrator only. Every value must be a whole number within its bounds.
 * Lowering any value needs a typed reason (the hold reason rules); raising needs none. Writes one audit row with each
 * changed value's old and new value, who, and the reason when one was given. Existing sealed copies keep their stored
 * expiry; the change applies to copies sealed afterwards. A save that changes nothing writes nothing.
 * `loaded` is the set of values the form was opened with. The row is locked for the save and the save is refused when
 * the stored values are no longer those, so two administrators cannot undo each other's change or skip the reason rule.
 */
export async function updateRetentionSettings(viewer: HealthViewer, input: { periods: unknown; loaded: unknown; reason?: unknown }) {
  const admin = await requireSystemAdmin(viewer, "UPDATE_RETENTION_SETTINGS", null, { flagOptional: true });
  const raw = input.periods && typeof input.periods === "object" ? (input.periods as Record<string, unknown>) : {};
  const next = Object.fromEntries(HEALTH_RETENTION_PERIOD_KEYS.map((key) => [key, raw[key]])) as unknown as HealthRetentionPeriods;
  const invalid = invalidRetentionPeriods(next);
  if (invalid.length > 0) {
    throw new HealthRecordError(
      "VALIDATION_FAILED",
      "Each period must be a whole number within its limits.",
      invalid.map((key) => ({ field: key, message: `Use a whole number from ${HEALTH_RETENTION_BOUNDS[key].min} to ${HEALTH_RETENTION_BOUNDS[key].max}.` })),
    );
  }
  const reasonGiven = typeof input.reason === "string" && input.reason.trim().length > 0;
  const prisma = getPrisma();
  const loaded = input.loaded && typeof input.loaded === "object" ? (input.loaded as Record<string, unknown>) : {};
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "HealthRetentionSettings" WHERE "id" = ${HEALTH_RETENTION_SETTINGS_ID} FOR UPDATE`;
    const current = await loadHealthRetentionPeriods(tx);
    if (HEALTH_RETENTION_PERIOD_KEYS.some((key) => loaded[key] !== current[key])) {
      throw new HealthRecordError("CONFLICT", "These values changed since you opened the page. Reload to see them.");
    }
    const changes = HEALTH_RETENTION_PERIOD_KEYS.filter((key) => current[key] !== next[key]).map((key) => ({ field: key, from: current[key], to: next[key] }));
    if (changes.length === 0) return { changed: false as const, periods: current };
    const lowered = loweredRetentionPeriods(current, next);
    // A reason is required to lower a period; one typed for a raise is kept too.
    const reason = lowered.length > 0 || reasonGiven ? parseSnapshotReason(input.reason) : null;
    await tx.healthRetentionSettings.upsert({
      where: { id: HEALTH_RETENTION_SETTINGS_ID },
      update: { ...next, updatedByUserId: admin.userId },
      create: { id: HEALTH_RETENTION_SETTINGS_ID, ...next, updatedByUserId: admin.userId },
    });
    await writeAuditLog({
      actorUserId: admin.userId,
      action: "HEALTH_RETENTION_SETTINGS_CHANGED",
      entityType: "HealthRetentionSettings",
      entityId: HEALTH_RETENTION_SETTINGS_ID,
      summary: "Changed the health record retention periods.",
      metadata: { ...healthAuditActor(admin).metadata, changes, lowered, reason },
    }, tx);
    return { changed: true as const, periods: next };
  });
}

// ---------------------------------------------------------------------------
// The dry-run retention report for health-type form answers (#2140).

type AnswerRetentionCounts = AnswerCounts;

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const asCount = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
function asCounts(value: unknown): AnswerRetentionCounts {
  const record = asRecord(value);
  return { checked: asCount(record.checked), dueNow: asCount(record.dueNow), skippedHeld: asCount(record.skippedHeld), unknownAge: asCount(record.unknownAge) };
}

/**
 * The latest dry-run report, read from its audit row: counts and event ids only. System administrators only; available
 * with the health records switch off. Null when no report has run yet. `liveRequested` says the live-mode switch is on
 * (it is refused: only the dry run exists).
 */
export async function viewAnswerRetentionReport(viewer: HealthViewer): Promise<{ report: AnswerRetentionReportView | null; liveRequested: boolean }> {
  await requireSystemAdmin(viewer, "VIEW_ANSWER_RETENTION_REPORT", null, { flagOptional: true });
  const row = await getPrisma().auditLog.findFirst({
    where: { action: ANSWER_RETENTION_REPORT_ACTION },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true, metadata: true },
  });
  const liveRequested = healthAnswerRetentionLiveRequested();
  if (!row) return { report: null, liveRequested };
  const metadata = asRecord(row.metadata);
  const periods = asRecord(metadata.periods);
  return {
    liveRequested,
    report: {
      ranAt: row.createdAt,
      periods: Object.keys(periods).length === 0 ? null : { minorKeepUntilAge: asCount(periods.minorKeepUntilAge), adultYearsAfterEvent: asCount(periods.adultYearsAfterEvent), graceDays: asCount(periods.graceDays) },
      total: asCounts(metadata.total),
      registrations: asCounts(metadata.registrations),
      clubForms: asCounts(metadata.clubForms),
      byEvent: Array.isArray(metadata.byEvent)
        ? metadata.byEvent.flatMap((entry) => {
          const record = asRecord(entry);
          return typeof record.eventId === "string" ? [{ eventId: record.eventId, ...asCounts(record) }] : [];
        })
        : [],
      byEventTruncated: metadata.byEventTruncated === true,
    },
  };
}

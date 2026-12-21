import { formatPersonName } from "@/lib/person-name";
import { HealthRecordLockedError } from "@/modules/health-records/locked-error";
import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { getPrisma } from "@/lib/prisma";
import { DataKeyUnavailableError, isDataEncryptionAvailable, isDataKeyUnavailable, isSealedDataLocked } from "@/lib/secret-box";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { requireHealthPrivacyAcknowledgment } from "@/modules/health-records/acknowledgment";
import { activeGrantsFor, auditBreakGlassRefusal, breakGlassRequired, recordBreakGlassUse } from "@/modules/health-records/break-glass";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { openHealthField, sealHealthField } from "@/modules/health-records/crypto";
import {
  HEALTH_CONSENT_TEXT,
  HEALTH_CONSENT_VERSION,
  clampHealthLinkDays,
  healthWindowOpen,
  viewerCanSeeEvent,
  viewerNeedsEvent,
  fieldValuesFromInput,
  hasHealthNoteFor,
  healthAuditActor,
  failsOnlyTypedChecks,
  healthFieldsNeedingCorrection,
  healthRecordInputSchemaFor,
  healthRecordStatus,
  TYPED_HEALTH_KEYS,
  isHealthFieldKey,
  viewerActorId,
  viewerCan,
  viewerCanReadValues,
  type HealthAction,
  type HealthRecordInput,
  type HealthRecordStatus,
  type HealthViewer,
} from "@/modules/health-records/domain";
import { HEALTH_LINK_UNAVAILABLE_MESSAGE, HEALTH_MEMBER_NOT_FOUND_MESSAGE, HealthRecordError } from "@/modules/health-records/errors";
import { healthRecordsEnabled, requireHealthRecordsEnabled } from "@/modules/health-records/flag";
import { loadBranding } from "@/modules/system-admin/branding";
import { HEALTH_RECORD_LINK_TEMPLATE_KEY, healthRecordLinkEmailContent } from "@/modules/health-records/link-email";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";

/**
 * Pathfinder Health Record storage and use (#611). Every entry point checks
 * the feature flag first, then the viewer, then writes its audit row, and only
 * then opens (or seals) any health value. Audit rows hold ids, counts and
 * years: never a health value, an address, a phone number or an email.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

type Client = Prisma.TransactionClient;

function unavailable() {
  return new HealthRecordError("LINK_UNAVAILABLE", HEALTH_LINK_UNAVAILABLE_MESSAGE);
}

/** Says only that a record exists and who can change it. Never a value. */
export const REGISTRAR_RECORD_EXISTS_MESSAGE = "A health record is already on file. The director or a deputy can update it.";

const REGISTRAR_WRITE_ONLY_MESSAGE = "Registrars can enter a health record but cannot read, confirm or send links for one.";

function isClubViewer(viewer: HealthViewer): viewer is Extract<HealthViewer, { kind: "CLUB_LEADER" | "CLUB_REGISTRAR" }> {
  return viewer.kind === "CLUB_LEADER" || viewer.kind === "CLUB_REGISTRAR";
}

/** Why a request was refused, as stored on its audit row. */
type RefusalReason = "OTHER_CLUB" | "WRITE_ONLY_ROLE" | "ROLE_NOT_ALLOWED" | "MEMBER_NOT_IN_CLUB" | "OUTSIDE_EVENT_SCOPE" | "LINK_NOT_IN_CLUB";

/** A refusal about who may reach what, so `auditingRefusals` can tell it from any other failed request. */
class HealthRefusal extends HealthRecordError {
  constructor(code: "FORBIDDEN" | "MEMBER_NOT_FOUND" | "LINK_NOT_FOUND", message: string, readonly reason: RefusalReason) {
    super(code, message);
  }
}

const memberNotFound = (reason: RefusalReason) => new HealthRefusal("MEMBER_NOT_FOUND", HEALTH_MEMBER_NOT_FOUND_MESSAGE, reason);

function allow(viewer: HealthViewer, organizationId: string, action: HealthAction) {
  if (!viewerCan(viewer, organizationId, action)) {
    // Another club's record is not found; a permitted viewer without this action is forbidden.
    if (isClubViewer(viewer) && viewer.organizationId !== organizationId) throw memberNotFound("OTHER_CLUB");
    if (viewer.kind === "CLUB_REGISTRAR") throw new HealthRefusal("FORBIDDEN", REGISTRAR_WRITE_ONLY_MESSAGE, "WRITE_ONLY_ROLE");
    if (viewer.kind === "CLUB_LEADER") throw memberNotFound("ROLE_NOT_ALLOWED");
    throw new HealthRefusal("FORBIDDEN", "Your access to health records is view-only.", "ROLE_NOT_ALLOWED");
  }
}

/** Ids are short opaque strings. Anything else is caller-supplied text and is never stored. */
function idShaped(value: string | null | undefined) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : "invalid";
}

/**
 * Runs a request and audits it if it is refused (ADR 0005, decided 2026-10-09:
 * refused attempts are audited): who, which club and member by id, and what was
 * attempted. Never a health value. The row is written outside any transaction
 * that rolled back, and the refusal stands even if the audit write fails.
 * Requests behind a private link carry no identity and do not come through here.
 */
async function auditingRefusals<T>(
  viewer: HealthViewer,
  target: { organizationId: string; memberId?: string; eventId?: string; linkId?: string },
  attempted: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (refusal) {
    if (refusal instanceof HealthRefusal) {
      const who = healthAuditActor(viewer);
      const save = attempted === "SAVE_RECORD" || attempted === "CONFIRM_RECORD";
      try {
        await writeAuditLog({
          actorUserId: who.actorUserId,
          action: save ? "HEALTH_RECORD_SAVE_REFUSED" : "HEALTH_RECORD_ACCESS_REFUSED",
          entityType: "HealthRecord",
          entityId: idShaped(target.memberId ?? target.linkId ?? target.organizationId),
          summary: "A request about a member's health record was refused.",
          metadata: {
            ...who.metadata,
            organizationId: idShaped(target.organizationId),
            rosterMemberId: target.memberId ? idShaped(target.memberId) : null,
            ...(target.eventId ? { eventId: idShaped(target.eventId) } : {}),
            ...(target.linkId ? { linkId: idShaped(target.linkId) } : {}),
            attempted,
            reason: refusal.reason,
          },
        });
      } catch (error) {
        const action = "Auditing a refused health record request failed";
        logError(action, error);
      }
    }
    throw refusal;
  }
}

/** Turns a validation failure into field messages only, so no submitted value is ever echoed. */
export function parseHealthRecordInput(raw: unknown, stored: Record<string, unknown> = {}): HealthRecordInput {
  try {
    return healthRecordInputSchemaFor(stored).parse(raw);
  } catch (error) {
    if (error instanceof ZodError) {
      const issues = error.issues.map((issue) => ({ field: String(issue.path[0] ?? ""), message: issue.message }));
      throw new HealthRecordError("VALIDATION_FAILED", issues[0]?.message ?? "Check the form and try again.", issues);
    }
    throw error;
  }
}

async function loadMember(
  client: Pick<Client, "clubRosterMember">,
  organizationId: string,
  memberId: string,
  now: Date,
  // An Area Coordinator's event-scoped view may reach a member whose roster row
  // is from the club year just ended (the window runs through the event's last day).
  options: { anyYear?: boolean } = {},
) {
  const member = await client.clubRosterMember.findFirst({
    where: { id: memberId, organizationId, status: "ACTIVE", ...(options.anyYear ? {} : { clubYear: clubYearFor(now) }) },
    select: {
      id: true,
      personId: true,
      organization: { select: { name: true, isActive: true, type: true, parentOrganization: { select: { name: true } } } },
      person: { select: { firstName: true, lastName: true } },
    },
  });
  if (!member || member.organization.type !== "CLUB" || !member.organization.isActive) {
    throw memberNotFound("MEMBER_NOT_IN_CLUB");
  }
  return member;
}

type LoadedMember = Awaited<ReturnType<typeof loadMember>>;

/**
 * An Area Coordinator, or staff with the health role, may open a record only
 * for a member who is an attendee of a submitted or confirmed registration by
 * this club for this event, and only while the event's window is open
 * (`healthWindowOpen`). Every miss, whatever the reason, is the same "not found".
 */
async function assertEventScope(
  client: Pick<Client, "clubEventRegistration">,
  input: { viewer: HealthViewer; eventId: string | undefined; organizationId: string; member: Pick<LoadedMember, "personId">; now: Date },
) {
  const notFound = () => memberNotFound("OUTSIDE_EVENT_SCOPE");
  if (!input.eventId || !input.member.personId || !viewerCanSeeEvent(input.viewer, input.eventId)) throw notFound();
  const registration = await client.clubEventRegistration.findFirst({
    where: {
      eventId: input.eventId,
      organizationId: input.organizationId,
      // A club outside the coordinator's ministries is not found (#843).
      ...(input.viewer.kind === "AREA_COORDINATOR" ? { organization: { clubKind: { in: [...input.viewer.kinds] } } } : {}),
      registration: {
        status: { in: ["SUBMITTED", "CONFIRMED"] },
        attendees: { some: { personId: input.member.personId } },
      },
    },
    select: { event: { select: { timezone: true, endsAt: true, isPublished: true, archivedAt: true } } },
  });
  // A deleted event takes its registrations with it; an unpublished or archived (#635) event is "not open".
  if (!registration || !registration.event.isPublished || registration.event.archivedAt || !healthWindowOpen(registration.event, input.now)) throw notFound();
}

/**
 * The member's record: by this roster row, or else the same person's record
 * from an earlier club year (rows are per year), which then reads as
 * "Needs update" until it is saved or confirmed again.
 */
async function findRecord(client: Pick<Client, "healthRecord">, organizationId: string, member: Pick<LoadedMember, "id" | "personId">) {
  const select = { id: true, confirmedClubYear: true, hasHealthNote: true, lastEnteredVia: true, importedAt: true, fields: { select: { fieldKey: true, sealedValue: true } } } as const;
  const own = await client.healthRecord.findUnique({ where: { rosterMemberId: member.id }, select });
  if (own) return own;
  if (!member.personId) return null;
  return client.healthRecord.findFirst({
    where: { organizationId, rosterMember: { personId: member.personId } },
    orderBy: { updatedAt: "desc" },
    select,
  });
}

function openFields(recordId: string, fields: Array<{ fieldKey: string; sealedValue: string }>) {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    if (isHealthFieldKey(field.fieldKey)) values[field.fieldKey] = openHealthField(recordId, field.fieldKey, field.sealedValue);
  }
  return values;
}

export type HealthTabView = {
  member: { id: string; firstName: string; lastName: string };
  club: { name: string; sponsoringChurch: string | null };
  status: HealthRecordStatus;
  hasHealthNote: boolean;
  /** True for a record imported from the 2026 online form that no director has reviewed yet (#878). */
  importedForReview: boolean;
  /** Opened values, keyed by field. Empty when no record exists. */
  values: Record<string, unknown>;
  /** Stored fields that fail today's checks (#855), by key, so the form can ask for a correction. Never a value. */
  needsCorrection: string[];
  canEdit: boolean;
  consentText: typeof HEALTH_CONSENT_TEXT;
  consentVersion: string;
};

/** Opens the Health tab. The audit row is written before any value is decrypted. */
export async function viewHealthRecord(
  viewer: HealthViewer,
  organizationId: string,
  memberId: string,
  now = new Date(),
  options: { eventId?: string } = {},
): Promise<HealthTabView> {
  requireHealthRecordsEnabled();
  return auditingRefusals(viewer, { organizationId, memberId, eventId: options.eventId }, "VIEW_RECORD", () => openHealthTab(viewer, organizationId, memberId, now, options));
}

async function openHealthTab(viewer: HealthViewer, organizationId: string, memberId: string, now: Date, options: { eventId?: string }): Promise<HealthTabView> {
  allow(viewer, organizationId, "VIEW");
  await requireHealthPrivacyAcknowledgment(viewer);
  const prisma = getPrisma();
  const scoped = viewerNeedsEvent(viewer);
  const member = await loadMember(prisma, organizationId, memberId, now, { anyYear: scoped });
  if (scoped) await assertEventScope(prisma, { viewer, eventId: options.eventId, organizationId, member, now });
  const record = await findRecord(prisma, organizationId, member);
  const who = healthAuditActor(viewer);
  // A system administrator (acting as a director or not) reads a live record only inside an unexpired break-glass
  // grant for that person (#929, ADR 0005 Addendum B). With no record there is nothing to open, so nothing is gated.
  let grantId: string | null = null;
  if (viewer.kind === "SYSTEM_ADMIN" && record) {
    grantId = member.personId ? (await activeGrantsFor(viewer, [member.personId], now)).get(member.personId) ?? null : null;
    if (!grantId) {
      await auditBreakGlassRefusal({
        actor: viewer,
        action: "HEALTH_RECORD_ACCESS_REFUSED",
        entityType: "HealthRecord",
        entityId: record.id,
        summary: "A read of a member's health record was refused: break-glass is required.",
        metadata: { organizationId: idShaped(organizationId), rosterMemberId: idShaped(memberId), personId: member.personId ? idShaped(member.personId) : null, attempted: "VIEW_RECORD" },
      });
      throw breakGlassRequired();
    }
  }
  // The view is audited before any value is decrypted (ADR 0005). The one thing decided first, without decrypting anything,
  // is whether every field's key is loaded: a record that cannot be opened because the personal-data key is unavailable
  // shows nothing, so it records no view and uses no break-glass grant (#1652).
  if (record && record.fields.some((field) => isHealthFieldKey(field.fieldKey) && isSealedDataLocked(field.sealedValue))) {
    throw new HealthRecordLockedError(formatPersonName({ firstName: member.person?.firstName, lastName: member.person?.lastName }), member.organization.name);
  }
  const viewAudit = {
    // No top-level eventId: that column feeds the event staff audit log, which must not list these views. The event is in the metadata.
    actorUserId: who.actorUserId,
    action: "HEALTH_RECORD_VIEWED",
    entityType: "HealthRecord",
    entityId: record?.id ?? memberId,
    summary: "Opened a member's health record.",
    metadata: {
      ...who.metadata,
      organizationId,
      rosterMemberId: memberId,
      recordExists: record !== null,
      // The event a coordinator or health-role viewer opened it through (null for everyone else).
      eventId: scoped ? options.eventId ?? null : null,
      // The grant this read used (a system administrator only).
      ...(grantId ? { grantId, personId: member.personId } : {}),
    },
  };
  if (grantId && member.personId && viewer.kind === "SYSTEM_ADMIN") {
    const useInput = { grantId, userId: viewer.userId, personId: member.personId, kind: "LIVE_RECORD" as const };
    await prisma.$transaction(async (tx) => {
      await recordBreakGlassUse(tx, useInput);
      await writeAuditLog(viewAudit, tx);
    });
  } else {
    await writeAuditLog(viewAudit);
  }
  const values = record ? openFields(record.id, record.fields) : {};
  return {
    member: { id: member.id, firstName: member.person?.firstName ?? "", lastName: member.person?.lastName ?? "" },
    club: { name: member.organization.name, sponsoringChurch: member.organization.parentOrganization?.name ?? null },
    status: healthRecordStatus(record, now),
    hasHealthNote: record?.hasHealthNote ?? false,
    importedForReview: Boolean(record?.importedAt),
    values,
    needsCorrection: healthFieldsNeedingCorrection(values),
    canEdit: viewerCan(viewer, organizationId, "EDIT"),
    consentText: HEALTH_CONSENT_TEXT,
    consentVersion: HEALTH_CONSENT_VERSION,
  };
}

function isUniqueViolation(error: unknown) {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

/**
 * Two first saves for the same person can both try to create the record; the
 * loser hits the unique key. Retry once (the record now exists, so it updates),
 * then answer a friendly conflict rather than an error.
 */
async function withFirstSaveRetry<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error)) throw new HealthRecordError("CONFLICT", "This record was just saved by someone else. Please reload and try again.");
    throw error;
  }
}

function requireEncryption() {
  if (!isDataEncryptionAvailable()) {
    // A key that is configured but not loaded is a different state from no key at all: the API answers it with its own 503.
    if (isDataKeyUnavailable()) throw new DataKeyUnavailableError();
    throw new HealthRecordError("ENCRYPTION_NOT_CONFIGURED", "Health records can't be saved right now. Please try again later.");
  }
}

/** Replaces the member's whole record with the submitted fields, each sealed on its own. */
async function writeRecord(
  tx: Client,
  input: {
    organizationId: string;
    member: Pick<LoadedMember, "id" | "personId">;
    input: HealthRecordInput;
    via: "DIRECTOR" | "LINK";
    savedBy: string | null;
    now: Date;
  },
) {
  const existing = await findRecord(tx, input.organizationId, input.member);
  const recordId = existing?.id ?? randomUUID();
  const values = fieldValuesFromInput(input.input, input.now);
  const rows = Object.entries(values).map(([fieldKey, value]) => ({ fieldKey, sealedValue: sealHealthField(recordId, fieldKey, value) }));
  const common = {
    confirmedClubYear: clubYearFor(input.now),
    lastConfirmedAt: input.now,
    hasHealthNote: hasHealthNoteFor(values),
    lastEnteredVia: input.via,
    lastSavedByActor: input.savedBy,
    // A director's or parent's save is the review of an imported record (#878).
    importedAt: null,
  };
  if (existing) {
    await tx.healthRecord.update({ where: { id: recordId }, data: { ...common, rosterMemberId: input.member.id } });
    await tx.healthRecordField.deleteMany({ where: { recordId } });
    await tx.healthRecordField.createMany({ data: rows.map((row) => ({ recordId, ...row })) });
  } else {
    await tx.healthRecord.create({
      data: {
        id: recordId,
        organizationId: input.organizationId,
        rosterMemberId: input.member.id,
        ...common,
        fields: { create: rows },
      },
    });
  }
  return { recordId, fieldCount: rows.length, hasHealthNote: common.hasHealthNote, created: !existing };
}

/** The member's stored values, opened for comparison only. Null when there is no record or it cannot be opened. */
async function storedTypedValuesForMember(organizationId: string, memberId: string, now: Date): Promise<Record<string, unknown> | null> {
  try {
    const prisma = getPrisma();
    const member = await loadMember(prisma, organizationId, memberId, now);
    const record = await findRecord(prisma, organizationId, member);
    // Only the typed keys are opened, never the clinical fields.
    const typed = TYPED_HEALTH_KEYS as readonly string[];
    return record ? openFields(record.id, record.fields.filter((field) => typed.includes(field.fieldKey))) : null;
  } catch {
    return null;
  }
}

/**
 * A director, deputy or Registrar types the record in from the paper form. Only a director or deputy changes
 * a record that already exists; a Registrar's save over one is refused (owner decision of 2026-10-14).
 */
export async function saveHealthRecord(viewer: HealthViewer, organizationId: string, memberId: string, rawInput: unknown, now = new Date()) {
  requireHealthRecordsEnabled();
  return auditingRefusals(viewer, { organizationId, memberId }, "SAVE_RECORD", () => saveAllowedRecord(viewer, organizationId, memberId, rawInput, now));
}

async function saveAllowedRecord(viewer: HealthViewer, organizationId: string, memberId: string, rawInput: unknown, now: Date) {
  allow(viewer, organizationId, "EDIT");
  await requireHealthPrivacyAcknowledgment(viewer);
  let input: HealthRecordInput;
  try {
    input = parseHealthRecordInput(rawInput);
  } catch (error) {
    if (!(error instanceof HealthRecordError) || error.code !== "VALIDATION_FAILED") throw error;
    // A write-only Registrar never has stored values opened for them, not even to compare: that would let
    // them probe what is stored by whether a guess is accepted.
    if (!viewerCanReadValues(viewer)) throw error;
    // Only when every failure is a typed phone, email or ZIP check: a plain failure opens nothing.
    const check = healthRecordInputSchemaFor().safeParse(rawInput);
    if (check.success || !failsOnlyTypedChecks(check.error.issues)) throw error;
    // Editing (#855): an old answer that fails today's checks and was not changed does not block the save. The
    // stored values are opened only to compare; no message or log carries one.
    const stored = await storedTypedValuesForMember(organizationId, memberId, now);
    if (!stored) throw error;
    input = parseHealthRecordInput(rawInput, stored);
  }
  requireEncryption();
  const who = healthAuditActor(viewer);
  try {
    return await withFirstSaveRetry(() => getPrisma().$transaction(async (tx) => {
      const member = await loadMember(tx, organizationId, memberId, now);
      if (viewer.kind === "CLUB_REGISTRAR") {
        // A Registrar may only create (owner decision of 2026-10-14). The member's row is locked so two saves
        // for the same member run one after the other; the check below then sees the first one's record. If a
        // create still races past the check, the unique key stops it and the retry lands here again, refused.
        await tx.$queryRaw`SELECT "id" FROM "ClubRosterMember" WHERE "id" = ${member.id} FOR UPDATE`;
        if (await findRecordMeta(tx, organizationId, member)) throw new HealthRecordError("RECORD_EXISTS", REGISTRAR_RECORD_EXISTS_MESSAGE);
      }
      const written = await writeRecord(tx, { organizationId, member, input, via: "DIRECTOR", savedBy: viewerActorId(viewer), now });
      await writeAuditLog({
        actorUserId: who.actorUserId,
        action: written.created ? "HEALTH_RECORD_CREATED" : "HEALTH_RECORD_UPDATED",
        entityType: "HealthRecord",
        entityId: written.recordId,
        summary: written.created ? "Created a member's health record." : "Updated a member's health record.",
        metadata: { ...who.metadata, organizationId, rosterMemberId: memberId, fieldCount: written.fieldCount, clubYear: clubYearFor(now) },
      }, tx);
      return { recordId: written.recordId, status: "CURRENT" as const };
    }));
  } catch (refusal) {
    if (viewer.kind === "CLUB_REGISTRAR" && refusal instanceof HealthRecordError && refusal.code === "RECORD_EXISTS") {
      // Audited outside the rolled-back transaction: ids and a reason only. The refusal stands if the audit fails.
      try {
        await writeAuditLog({
          actorUserId: who.actorUserId,
          action: "HEALTH_RECORD_SAVE_REFUSED",
          entityType: "HealthRecord",
          entityId: idShaped(memberId),
          summary: "A Registrar's save over an existing health record was refused.",
          metadata: { ...who.metadata, organizationId: idShaped(organizationId), rosterMemberId: idShaped(memberId), reason: "RECORD_EXISTS" },
        });
      } catch (error) {
        const action = "Auditing a refused health record save failed";
        logError(action, error);
      }
    }
    throw refusal;
  }
}

/** The director confirms last year's record is still right for this club year. */
export async function confirmHealthRecord(viewer: HealthViewer, organizationId: string, memberId: string, now = new Date()) {
  requireHealthRecordsEnabled();
  return auditingRefusals(viewer, { organizationId, memberId }, "CONFIRM_RECORD", () => confirmAllowedRecord(viewer, organizationId, memberId, now));
}

async function confirmAllowedRecord(viewer: HealthViewer, organizationId: string, memberId: string, now: Date) {
  allow(viewer, organizationId, "CONFIRM");
  await requireHealthPrivacyAcknowledgment(viewer);
  const who = healthAuditActor(viewer);
  return getPrisma().$transaction(async (tx) => {
    const member = await loadMember(tx, organizationId, memberId, now);
    const record = await findRecord(tx, organizationId, member);
    if (!record) throw new HealthRecordError("MEMBER_NOT_FOUND", "There is no health record to confirm yet.");
    await tx.healthRecord.update({
      where: { id: record.id },
      data: { confirmedClubYear: clubYearFor(now), lastConfirmedAt: now, rosterMemberId: member.id, lastSavedByActor: viewerActorId(viewer), importedAt: null },
    });
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "HEALTH_RECORD_CONFIRMED",
      entityType: "HealthRecord",
      entityId: record.id,
      summary: "Confirmed a member's health record for the club year.",
      metadata: { ...who.metadata, organizationId, rosterMemberId: memberId, clubYear: clubYearFor(now) },
    }, tx);
    return { recordId: record.id, status: "CURRENT" as const };
  });
}

export type HealthSummary = { status: HealthRecordStatus; hasHealthNote: boolean };

/**
 * Status and the plain "has a health note" flag for a club's members. No
 * health text and no decryption, so it is not a view of the record and is
 * not audited; it still requires a permitted viewer.
 */
export async function healthSummariesForMembers(
  viewer: HealthViewer,
  organizationId: string,
  memberIds: string[],
  now = new Date(),
): Promise<Record<string, HealthSummary>> {
  requireHealthRecordsEnabled();
  await auditingRefusals(viewer, { organizationId }, "VIEW_SUMMARIES", async () => {
    allow(viewer, organizationId, "VIEW");
    await requireHealthPrivacyAcknowledgment(viewer);
    // Event-scoped viewers have no roster-wide view; only the event-scoped record.
    if (viewerNeedsEvent(viewer)) throw new HealthRefusal("FORBIDDEN", "Health summaries are for the club's own leaders and system administrators.", "ROLE_NOT_ALLOWED");
  });
  if (memberIds.length === 0) return {};
  const records = await getPrisma().healthRecord.findMany({
    where: { organizationId, rosterMemberId: { in: memberIds } },
    select: { rosterMemberId: true, confirmedClubYear: true, hasHealthNote: true },
  });
  const byMember = new Map(records.map((record) => [record.rosterMemberId, record]));
  // A system administrator sees the clinical "has a health note" flag only for people with an unexpired break-glass
  // grant (#929); the status (current or needs update) says nothing about the record's content and stays.
  let noteVisible: (memberId: string) => boolean = () => true;
  if (viewer.kind === "SYSTEM_ADMIN") {
    const people = await getPrisma().clubRosterMember.findMany({ where: { id: { in: memberIds }, organizationId }, select: { id: true, personId: true } });
    const grants = await activeGrantsFor(viewer, people.flatMap((person) => (person.personId ? [person.personId] : [])), now);
    const granted = new Set(people.filter((person) => person.personId !== null && grants.has(person.personId)).map((person) => person.id));
    noteVisible = (memberId) => granted.has(memberId);
  }
  return Object.fromEntries(memberIds.map((id) => {
    const record = byMember.get(id) ?? null;
    return [id, { status: healthRecordStatus(record, now), hasHealthNote: noteVisible(id) ? record?.hasHealthNote ?? false : false }];
  }));
}

// ---------------------------------------------------------------------------
// The write-only Registrar (#923). Nothing below opens, selects or returns a
// stored health value: the queries ask for ids, the club year and a date.

export type HealthEntryView = {
  member: { id: string; firstName: string; lastName: string };
  club: { name: string; sponsoringChurch: string | null };
  /** The one fact a Registrar learns about a stored record, beside its status. */
  exists: boolean;
  status: HealthRecordStatus;
  consentText: typeof HEALTH_CONSENT_TEXT;
  consentVersion: string;
};

/** Record metadata for a member (same person-follows-year rule as `findRecord`), with no field rows. */
async function findRecordMeta(client: Pick<Client, "healthRecord">, organizationId: string, member: Pick<LoadedMember, "id" | "personId">) {
  const select = { confirmedClubYear: true } as const;
  const own = await client.healthRecord.findUnique({ where: { rosterMemberId: member.id }, select });
  if (own) return own;
  if (!member.personId) return null;
  return client.healthRecord.findFirst({ where: { organizationId, rosterMember: { personId: member.personId } }, orderBy: { updatedAt: "desc" }, select });
}

/**
 * What a Registrar sees for one member: that a record exists and its status.
 * For the entry page; never a value or a date.
 */
export async function viewHealthEntryStatus(viewer: HealthViewer, organizationId: string, memberId: string, now = new Date()): Promise<HealthEntryView> {
  requireHealthRecordsEnabled();
  const prisma = getPrisma();
  const member = await auditingRefusals(viewer, { organizationId, memberId }, "VIEW_ENTRY_STATUS", async () => {
    if (viewer.kind !== "CLUB_REGISTRAR") throw new HealthRefusal("FORBIDDEN", "This page is for a club Registrar. Directors and deputies open the record itself.", "ROLE_NOT_ALLOWED");
    allow(viewer, organizationId, "EDIT");
    await requireHealthPrivacyAcknowledgment(viewer);
    return loadMember(prisma, organizationId, memberId, now);
  });
  const record = await findRecordMeta(prisma, organizationId, member);
  return {
    member: { id: member.id, firstName: member.person?.firstName ?? "", lastName: member.person?.lastName ?? "" },
    club: { name: member.organization.name, sponsoringChurch: member.organization.parentOrganization?.name ?? null },
    exists: record !== null,
    status: healthRecordStatus(record, now),
    consentText: HEALTH_CONSENT_TEXT,
    consentVersion: HEALTH_CONSENT_VERSION,
  };
}

/** Status only, for a Registrar's roster rows: no clinical-note flag, no text. */
export async function healthEntryStatusesForMembers(
  viewer: HealthViewer,
  organizationId: string,
  memberIds: string[],
  now = new Date(),
): Promise<Record<string, { status: HealthRecordStatus }>> {
  requireHealthRecordsEnabled();
  await auditingRefusals(viewer, { organizationId }, "VIEW_ENTRY_STATUSES", async () => {
    if (viewer.kind !== "CLUB_REGISTRAR") throw new HealthRefusal("FORBIDDEN", "This list is for a club Registrar.", "ROLE_NOT_ALLOWED");
    allow(viewer, organizationId, "EDIT");
    await requireHealthPrivacyAcknowledgment(viewer);
  });
  if (memberIds.length === 0) return {};
  const prisma = getPrisma();
  // Same rule as `findRecordMeta`: the person's record from an earlier club year counts as on file, because a
  // Registrar's save over it would be refused.
  const members = await prisma.clubRosterMember.findMany({ where: { id: { in: memberIds }, organizationId }, select: { id: true, personId: true } });
  const personIds = members.flatMap((member) => (member.personId ? [member.personId] : []));
  const records = await prisma.healthRecord.findMany({
    where: {
      organizationId,
      OR: [{ rosterMemberId: { in: memberIds } }, ...(personIds.length > 0 ? [{ rosterMember: { personId: { in: personIds } } }] : [])],
    },
    select: { rosterMemberId: true, confirmedClubYear: true, updatedAt: true, rosterMember: { select: { personId: true } } },
  });
  const byMember = new Map(records.map((record) => [record.rosterMemberId, record]));
  const personOf = new Map(members.map((member) => [member.id, member.personId]));
  const forMember = (id: string) => {
    const own = byMember.get(id);
    if (own) return own;
    const personId = personOf.get(id);
    if (!personId) return null;
    return records
      .filter((record) => record.rosterMember.personId === personId)
      .sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0))[0] ?? null;
  };
  return Object.fromEntries(memberIds.map((id) => [id, { status: healthRecordStatus(forMember(id), now) }]));
}

/**
 * The plain "a health record exists" marker for a club's roster rows (#611),
 * for any viewer who can already see those rows, including one with no health
 * access. One boolean per member and nothing else: not whether it holds a
 * clinical note, no status, no text, no decryption. A record is found by
 * person within the club, so one still attached to an earlier year's row
 * counts. The caller must already hold roster access for `organizationId`;
 * with the feature off it returns nothing.
 */
export async function healthRecordFlagsForRoster(organizationId: string, memberIds: string[]): Promise<Record<string, boolean>> {
  if (!healthRecordsEnabled() || memberIds.length === 0) return {};
  const prisma = getPrisma();
  const members = await prisma.clubRosterMember.findMany({
    where: { id: { in: memberIds }, organizationId },
    select: { id: true, personId: true },
  });
  const personIds = members.flatMap((member) => (member.personId ? [member.personId] : []));
  const records = await prisma.healthRecord.findMany({
    where: {
      organizationId,
      OR: [{ rosterMemberId: { in: memberIds } }, ...(personIds.length > 0 ? [{ rosterMember: { personId: { in: personIds } } }] : [])],
    },
    select: { rosterMemberId: true, rosterMember: { select: { personId: true } } },
  });
  const rowsWithRecord = new Set(records.map((record) => record.rosterMemberId));
  const peopleWithRecord = new Set(records.flatMap((record) => (record.rosterMember.personId ? [record.rosterMember.personId] : [])));
  return Object.fromEntries(
    members
      .filter((member) => rowsWithRecord.has(member.id) || (member.personId !== null && peopleWithRecord.has(member.personId)))
      .map((member) => [member.id, true]),
  );
}

// ---------------------------------------------------------------------------
// Parent private links. Same shape as club form links (#610): only the hash
// of the token is stored, the token is minted when the email is delivered,
// and a link works once.

export type CreateHealthLinkInput = {
  organizationId: string;
  rosterMemberId: string;
  recipientEmail: string;
  expiresInDays?: number;
};

export async function createHealthRecordLink(viewer: HealthViewer, input: CreateHealthLinkInput, now = new Date()) {
  requireHealthRecordsEnabled();
  return auditingRefusals(viewer, { organizationId: input.organizationId, memberId: input.rosterMemberId }, "SEND_LINK", () => createAllowedLink(viewer, input, now));
}

async function createAllowedLink(viewer: HealthViewer, input: CreateHealthLinkInput, now: Date) {
  allow(viewer, input.organizationId, "SEND_LINK");
  if (viewer.kind !== "CLUB_LEADER") throw new HealthRefusal("FORBIDDEN", "Only the club's director or deputy can send a link.", "ROLE_NOT_ALLOWED");
  await requireHealthPrivacyAcknowledgment(viewer);
  if (!isAccountEmailConfigured()) {
    throw new HealthRecordError("EMAIL_NOT_CONFIGURED", "Email isn't set up on this server, so a link can't be sent yet.");
  }
  const prisma = getPrisma();
  const member = await loadMember(prisma, input.organizationId, input.rosterMemberId, now);
  const days = clampHealthLinkDays(input.expiresInDays);
  const expiresAt = new Date(now.getTime() + days * DAY_MS);
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  const sender = getAccountEmailSender(await loadBranding());
  const content = healthRecordLinkEmailContent({
    clubName: member.organization.name,
    days,
    expiresOn: formatInConferenceTime(expiresAt, { month: "long", day: "numeric", year: "numeric" }),
    productName: (await loadBranding(prisma)).productName,
  });
  const who = healthAuditActor(viewer);

  return prisma.$transaction(async (tx) => {
    // One live link per member: a new one withdraws any earlier open link.
    await tx.healthRecordLink.updateMany({
      where: { rosterMemberId: input.rosterMemberId, status: "OPEN" },
      data: { status: "REVOKED", revokedAt: now, tokenHash: null },
    });
    const link = await tx.healthRecordLink.create({
      data: {
        organizationId: input.organizationId,
        rosterMemberId: input.rosterMemberId,
        clubYear: clubYearFor(now),
        recipientEmail,
        expiresAt,
        createdByActor: viewerActorId(viewer),
      },
      select: { id: true },
    });
    const message = await tx.messageOutbox.create({
      data: {
        eventId: null,
        templateKey: HEALTH_RECORD_LINK_TEMPLATE_KEY,
        recipientKind: "ACCOUNT",
        recipientEmail,
        recipientName: null,
        senderNameSnapshot: sender.name,
        senderEmailSnapshot: sender.address,
        replyToEmailSnapshot: sender.replyTo,
        subjectSnapshot: content.subject,
        bodyTextSnapshot: content.bodyText,
        metadata: { trigger: "HEALTH_RECORD_LINK", accountEmail: true, realDelivery: true, healthRecordLinkId: link.id },
        idempotencyKey: `health-record-link:${link.id}`,
        correlationId: randomUUID(),
        status: "PENDING",
      },
      select: { id: true },
    });
    await tx.healthRecordLink.update({ where: { id: link.id }, data: { messageId: message.id } });
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "HEALTH_RECORD_LINK_CREATED",
      entityType: "HealthRecordLink",
      entityId: link.id,
      summary: "Sent a private link to fill in a health record.",
      // No address, no token: who sent it, for which member, and when it expires.
      metadata: { ...who.metadata, organizationId: input.organizationId, rosterMemberId: input.rosterMemberId, expiresAt: expiresAt.toISOString() },
    }, tx);
    return { linkId: link.id, messageId: message.id, expiresAt };
  });
}

export type HealthLinkState = "OPEN" | "USED" | "REVOKED" | "EXPIRED";

export function healthLinkState(link: { status: string; expiresAt: Date }, now: Date): HealthLinkState {
  if (link.status === "USED") return "USED";
  if (link.status === "REVOKED") return "REVOKED";
  return link.expiresAt <= now ? "EXPIRED" : "OPEN";
}

/** A member's recent links: never a token. */
export async function listHealthRecordLinks(viewer: HealthViewer, organizationId: string, memberId: string, now = new Date()) {
  requireHealthRecordsEnabled();
  await auditingRefusals(viewer, { organizationId, memberId }, "LIST_LINKS", async () => {
    allow(viewer, organizationId, "SEND_LINK");
    if (viewer.kind !== "CLUB_LEADER") throw new HealthRefusal("FORBIDDEN", "Only the club's director or deputy can see links.", "ROLE_NOT_ALLOWED");
    await requireHealthPrivacyAcknowledgment(viewer);
  });
  const links = await getPrisma().healthRecordLink.findMany({
    where: { organizationId, rosterMemberId: memberId },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { id: true, recipientEmail: true, status: true, expiresAt: true, usedAt: true, createdAt: true },
  });
  return links.map((link) => ({
    id: link.id,
    recipientEmail: link.recipientEmail,
    state: healthLinkState(link, now),
    expiresAt: link.expiresAt.toISOString(),
    usedAt: link.usedAt?.toISOString() ?? null,
    createdAt: link.createdAt.toISOString(),
  }));
}

export async function revokeHealthRecordLink(viewer: HealthViewer, organizationId: string, linkId: string, now = new Date()) {
  requireHealthRecordsEnabled();
  return auditingRefusals(viewer, { organizationId, linkId }, "REVOKE_LINK", () => revokeAllowedLink(viewer, organizationId, linkId, now));
}

async function revokeAllowedLink(viewer: HealthViewer, organizationId: string, linkId: string, now: Date) {
  allow(viewer, organizationId, "SEND_LINK");
  if (viewer.kind !== "CLUB_LEADER") throw new HealthRefusal("FORBIDDEN", "Only the club's director or deputy can withdraw a link.", "ROLE_NOT_ALLOWED");
  await requireHealthPrivacyAcknowledgment(viewer);
  const who = healthAuditActor(viewer);
  return getPrisma().$transaction(async (tx) => {
    const link = await tx.healthRecordLink.findFirst({ where: { id: linkId, organizationId }, select: { id: true } });
    if (!link) throw new HealthRefusal("LINK_NOT_FOUND", "That link could not be found.", "LINK_NOT_IN_CLUB");
    const revoked = await tx.healthRecordLink.updateMany({
      where: { id: link.id, status: "OPEN" },
      data: { status: "REVOKED", revokedAt: now, tokenHash: null },
    });
    if (revoked.count === 0) throw new HealthRecordError("LINK_UNAVAILABLE", "That link was already used or withdrawn.");
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "HEALTH_RECORD_LINK_REVOKED",
      entityType: "HealthRecordLink",
      entityId: link.id,
      summary: "Withdrew a private link to a health record.",
      metadata: { ...who.metadata, organizationId },
    }, tx);
  });
}

// ---------------------------------------------------------------------------
// The public side: no account, only the token.

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;

async function findUsableLink(token: string, now: Date) {
  requireHealthRecordsEnabled();
  if (!TOKEN_PATTERN.test(token)) throw unavailable();
  const link = await getPrisma().healthRecordLink.findUnique({
    where: { tokenHash: hashOpaqueToken(token) },
    select: {
      id: true,
      status: true,
      expiresAt: true,
      organizationId: true,
      rosterMemberId: true,
      rosterMember: {
        select: {
          id: true,
          personId: true,
          status: true,
          clubYear: true,
          person: { select: { firstName: true } },
          organization: { select: { name: true, isActive: true, type: true } },
        },
      },
    },
  });
  if (
    !link
    || link.status !== "OPEN"
    || link.expiresAt <= now
    || link.rosterMember.status !== "ACTIVE"
    || !link.rosterMember.organization.isActive
    || link.rosterMember.organization.type !== "CLUB"
  ) {
    throw unavailable();
  }
  // The link names a roster row, but rows are per club year. A link for an older
  // year must write to the person's current-year row, never move the record back
  // onto the old one; with no current-year row it is as good as unusable.
  let member: { id: string; personId: string | null; firstName: string } = {
    id: link.rosterMember.id,
    personId: link.rosterMember.personId,
    firstName: link.rosterMember.person?.firstName ?? "",
  };
  if (link.rosterMember.clubYear !== clubYearFor(now)) {
    if (!link.rosterMember.personId) throw unavailable();
    const current = await getPrisma().clubRosterMember.findFirst({
      where: { organizationId: link.organizationId, personId: link.rosterMember.personId, clubYear: clubYearFor(now), status: "ACTIVE" },
      select: { id: true, personId: true, person: { select: { firstName: true } } },
    });
    if (!current) throw unavailable();
    member = { id: current.id, personId: current.personId, firstName: current.person?.firstName ?? "" };
  }
  return { ...link, member };
}

/** What the link's page shows: the club, the member's first name, and the empty form. Never any stored value. */
export async function resolveHealthLinkForFill(token: string, now = new Date()) {
  const link = await findUsableLink(token, now);
  return {
    clubName: link.rosterMember.organization.name,
    memberFirstName: link.member.firstName,
    consentText: HEALTH_CONSENT_TEXT,
    consentVersion: HEALTH_CONSENT_VERSION,
  };
}

/**
 * Submits the record behind a link, exactly once. The link is spent by a
 * guarded update inside the same transaction that writes the record, so two
 * requests racing with the same link cannot both succeed.
 */
export async function submitHealthRecordViaLink(token: string, rawInput: unknown, now = new Date()) {
  const link = await findUsableLink(token, now);
  const input = parseHealthRecordInput(rawInput);
  requireEncryption();
  const tokenHash = hashOpaqueToken(token);
  return withFirstSaveRetry(() => getPrisma().$transaction(async (tx) => {
    const spent = await tx.healthRecordLink.updateMany({
      where: { id: link.id, tokenHash, status: "OPEN", expiresAt: { gt: now } },
      data: { status: "USED", usedAt: now, tokenHash: null },
    });
    if (spent.count === 0) throw unavailable();
    const written = await writeRecord(tx, {
      organizationId: link.organizationId,
      member: { id: link.member.id, personId: link.member.personId },
      input,
      via: "LINK",
      savedBy: null,
      now,
    });
    await writeAuditLog({
      action: "HEALTH_RECORD_LINK_SUBMITTED",
      entityType: "HealthRecord",
      entityId: written.recordId,
      summary: "A health record was submitted through a private link.",
      metadata: { organizationId: link.organizationId, rosterMemberId: link.member.id, linkId: link.id, fieldCount: written.fieldCount, clubYear: clubYearFor(now) },
    }, tx);
    return { recordId: written.recordId };
  }));
}

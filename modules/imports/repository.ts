import "server-only";
import { IMPORTED_SUBMISSION_KEY_PREFIX } from "@/modules/imports/submission-keys";
import { carryRulesToReplacedPerson } from "@/modules/attendee-groups/person-records";
import { personUseBatch } from "@/modules/registrations/shared-person";
import { appendSubmissionCharge, appendTotalChange, staffLedgerActor } from "@/modules/ledger/entries";
import { moneyToCents } from "@/modules/payments/square-domain";
import { recordRegistrationClassChanges, withClassChangeKick } from "@/modules/honors/class-change-log";

import { createHash, randomUUID } from "node:crypto";
import { ImportRecordStatus, ImportRunStatus, Prisma, type PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { assertEventOpenForMoney, EventClosedError } from "@/modules/events/money-lock";
import { logError } from "@/lib/logger";
import { refreshBackgroundCheckMatchesForRegistrations } from "@/modules/background-checks/refresh-after-write";
import { holdRegistration, reconcileSessionFees } from "@/modules/event-sessions/fees";
import { dropSessionSignups, keepSessionSignups } from "@/modules/event-sessions/same-person";
import { createImportSnapshotIdentity, CsvImportError, parseImportCsv, type NormalizedImportData, type ParsedImportRow } from "@/modules/imports/csv-parser";
import { parseWr26Bundle, type Wr26BundleFile } from "@/modules/imports/wr26-bundle";
import { formatPersonName } from "@/lib/person-name";

const SOURCE_SYSTEM = "WR26_CSV_STAGING";
const WR26_BUNDLE_SOURCE_SYSTEM = "WR26_GOOGLE_SHEETS_BUNDLE";
type DatabaseClient = PrismaClient | Prisma.TransactionClient;

/**
 * An import may not bring a cancelled or waitlisted registration back to submitted or confirmed (#880). Seats are counted by
 * registration status, so that would re-occupy every Honors Weekend class seat it held without the capacity check a staff
 * reactivation or promotion makes. Staff reactivate or promote it from the registration, which also reports any class picks
 * that no longer fit.
 */
export function importWouldReinstate(currentStatus: string, nextStatus: string) {
  return (currentStatus === "CANCELLED" || currentStatus === "WAITLISTED") && (nextStatus === "SUBMITTED" || nextStatus === "CONFIRMED");
}

export function importReinstateRefusal(confirmationCode: string, currentStatus: string) {
  return `Registration ${confirmationCode} is ${currentStatus.toLowerCase()}, and an import does not bring it back. Reactivate or promote it from the registration so its class seats are checked, then import again.`;
}

export class ImportOperationError extends Error {
  constructor(
    public readonly code: "IMPORT_NOT_FOUND" | "IMPORT_HAS_ERRORS" | "IMPORT_NOT_READY" | "IMPORT_CONFLICT",
    message: string,
  ) {
    super(message);
    this.name = "ImportOperationError";
  }
}

function jsonObject(value: Prisma.JsonValue | null): Record<string, Prisma.JsonValue> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, Prisma.JsonValue> : {};
}

function jsonStrings(value: Prisma.JsonValue | null): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function normalizedData(value: Prisma.JsonValue | null): NormalizedImportData {
  return value as unknown as NormalizedImportData;
}

function hasInvalidLegacyPromoData(data: NormalizedImportData) {
  return data.legacyPromoCodes?.some((promo) => (
    !Number.isSafeInteger(promo.discountValue)
    || promo.discountValue < 0
    || !Number.isSafeInteger(promo.redeemedCount)
    || promo.redeemedCount < 0
    || (
      promo.maximumUses !== null
      && (
        !Number.isSafeInteger(promo.maximumUses)
        || promo.maximumUses < 0
      )
    )
  )) ?? false;
}

async function getEventTotals(client: DatabaseClient, eventId: string) {
  const [registrationTotals, attendees] = await Promise.all([
    client.registration.aggregate({ where: { eventId }, _count: true, _sum: { totalAmount: true } }),
    client.registrationAttendee.count({ where: { eventId } }),
  ]);
  return {
    registrations: registrationTotals._count,
    attendees,
    totalAmountCents: Math.round(Number(registrationTotals._sum.totalAmount ?? 0) * 100),
  };
}

type RunWithRecords = Prisma.ImportRunGetPayload<{
  include: { records: true; startedBy: { select: { displayName: true } } };
}>;

function serializeRun(run: RunWithRecords) {
  const records = run.records.sort((left, right) => left.sourceRow - right.sourceRow).map((record) => ({
    id: record.id,
    sourceRow: record.sourceRow,
    sourceRecordKey: record.sourceRecordKey,
    confirmationCode: record.confirmationCode ?? "",
    status: record.status,
    proposedAction: record.proposedAction,
    matchedPersonId: record.matchedPersonId,
    matchedRegistrationId: record.matchedRegistrationId,
    committedEntityId: record.committedEntityId,
    raw: jsonObject(record.rawSnapshot),
    normalizedData: record.normalizedData ? normalizedData(record.normalizedData) : null,
    differences: Array.isArray(record.differences) ? record.differences : [],
    warnings: jsonStrings(record.warnings),
    errors: jsonStrings(record.errors),
  }));
  return {
    id: run.id,
    eventId: run.eventId,
    sourceSystem: run.sourceSystem,
    sourceRunKey: run.sourceRunKey,
    fileName: run.fileName ?? "Imported CSV",
    sourceChecksum: run.sourceChecksum ?? "",
    status: run.status,
    recordsCreated: run.recordsCreated,
    recordsUpdated: run.recordsUpdated,
    recordsSkipped: run.recordsSkipped,
    warnings: run.warnings,
    errors: run.errors,
    summary: jsonObject(run.summary),
    startedAt: run.startedAt.toISOString(),
    completedAt: run.completedAt?.toISOString() ?? null,
    startedBy: run.startedBy.displayName,
    records,
  };
}

export type ImportRunRecord = ReturnType<typeof serializeRun>;

async function loadRun(eventId: string, importRunId: string) {
  return getPrisma().importRun.findFirst({
    where: { id: importRunId, eventId },
    include: { records: true, startedBy: { select: { displayName: true } } },
  });
}

export async function getImportRun(eventId: string, importRunId: string) {
  const run = await loadRun(eventId, importRunId);
  return run ? serializeRun(run) : null;
}

export async function listImportRuns(eventId: string) {
  const runs = await getPrisma().importRun.findMany({
    where: { eventId },
    orderBy: { startedAt: "desc" },
    take: 15,
    include: { records: true, startedBy: { select: { displayName: true } } },
  });
  return runs.map(serializeRun);
}

export async function getImportReconciliation(eventId: string) {
  const [target, latestRun] = await Promise.all([
    getEventTotals(getPrisma(), eventId),
    getPrisma().importRun.findFirst({
      where: { eventId, status: "COMPLETED" },
      orderBy: { completedAt: "desc" },
      select: { id: true, fileName: true, completedAt: true, summary: true },
    }),
  ]);
  return {
    target,
    latestRun: latestRun ? {
      id: latestRun.id,
      fileName: latestRun.fileName ?? "Imported CSV",
      completedAt: latestRun.completedAt?.toISOString() ?? null,
      summary: jsonObject(latestRun.summary),
    } : null,
  };
}

type ContactDetails = { firstName: string; lastName: string; email: string | null; phone: string | null };

function currentContact(existing: {
  contactSnapshot?: unknown;
  accountHolderPerson: { firstName: string; lastName: string; normalizedEmail: string | null; phone: string | null };
}): ContactDetails {
  const saved = jsonObject(existing.contactSnapshot as Prisma.JsonValue);
  const text = (key: string) => (typeof saved[key] === "string" && saved[key] ? saved[key] as string : null);
  const person = existing.accountHolderPerson;
  return {
    firstName: text("firstName") ?? person.firstName,
    lastName: text("lastName") ?? person.lastName,
    email: text("email")?.toLowerCase() ?? person.normalizedEmail,
    phone: text("phone") ?? person.phone,
  };
}

/** Whether the row says something else about the contact. A blank email or phone says nothing. */
function contactDiffers(data: NormalizedImportData, person: { firstName: string; lastName: string; normalizedEmail: string | null; phone: string | null }) {
  return person.firstName !== data.firstName || person.lastName !== data.lastName
    || Boolean(data.email && person.normalizedEmail !== data.email)
    || Boolean(data.phone && person.phone !== data.phone);
}

/** The row's contact details as saved on one registration, leaving out blank cells. */
function contactFromRow(data: NormalizedImportData) {
  return {
    firstName: data.firstName,
    lastName: data.lastName,
    ...(data.email ? { email: data.email } : {}),
    ...(data.phone ? { phone: data.phone } : {}),
  };
}

const SHARED_CONTACT_WARNING = "Contact details saved on this registration only: the person record is used elsewhere.";

function differencesFor(
  data: NormalizedImportData,
  existing: {
    status: string;
    totalAmount: { toString(): string };
    submittedAt: Date | null;
    contactSnapshot?: unknown;
    accountHolderPerson: { id: string; firstName: string; lastName: string; normalizedEmail: string | null; phone: string | null };
    attendees: Array<{ attendeeType: string }>;
    /** Its session fee lines (#2428). */
    adjustments?: Array<{ amountCents: number }>;
  },
) {
  // What this registration shows for its contact: its own saved details, else the Person's.
  const contact = currentContact(existing);
  const checks: Array<[string, string | number | null, string | number | null]> = [
    ["firstName", data.firstName, contact.firstName],
    ["lastName", data.lastName, contact.lastName],
    // A blank cell clears nothing, so it is not a change.
    ["email", data.email || contact.email, contact.email],
    ["phone", data.phone || contact.phone, contact.phone],
    ["status", data.status, existing.status],
    // The source system knows nothing of session fees, so its total is compared without them.
    ["totalAmountCents", data.totalAmountCents, Math.round(Number(existing.totalAmount) * 100) - (existing.adjustments ?? []).reduce((total, line) => total + line.amountCents, 0)],
    ["submittedAt", data.submittedAt, existing.submittedAt?.toISOString() ?? null],
    ["attendeeType", data.attendeeType, existing.attendees[0]?.attendeeType ?? null],
  ];
  return checks.filter(([, source, target]) => source !== target).map(([field, source, target]) => ({ field, source, target }));
}

async function previewImportRows(input: {
  eventId: string;
  actorUserId: string;
  fileName: string;
  sourceSystem: string;
  checksum: string;
  sourceRunKey: string;
  headers: string[];
  rows: ParsedImportRow[];
  extraSummary?: Record<string, Prisma.InputJsonValue>;
}) {
  const { eventId, actorUserId, fileName, sourceSystem, checksum, sourceRunKey } = input;
  const existingRun = await getPrisma().importRun.findUnique({ where: { sourceSystem_sourceRunKey: { sourceSystem, sourceRunKey } } });
  if (existingRun) return { run: (await getImportRun(eventId, existingRun.id))!, reused: true };

  const validRows = input.rows.filter((row): row is typeof row & { data: NormalizedImportData } => Boolean(row.data));
  const confirmationCodes = validRows.map((row) => row.data.confirmationCode);
  const emails = validRows.map((row) => row.data.email).filter(Boolean);
  const [existingRegistrations, existingPeople, targetBefore] = await Promise.all([
    getPrisma().registration.findMany({
      where: { eventId, confirmationCode: { in: confirmationCodes } },
      include: { accountHolderPerson: true, attendees: { orderBy: { position: "asc" } }, staffInvitation: { select: { id: true } }, adjustments: { where: { kind: "SESSION_FEE" }, select: { amountCents: true } } },
    }),
    getPrisma().person.findMany({ where: { normalizedEmail: { in: emails } } }),
    getEventTotals(getPrisma(), eventId),
  ]);
  const registrationByCode = new Map(existingRegistrations.map((registration) => [registration.confirmationCode, registration]));
  const personByEmail = new Map(existingPeople.map((person) => [person.normalizedEmail, person]));

  /**
   * Attendee answers — meals, shirt sizes, ranked seminar choices — are only
   * viewable through a submission bound to a published form version. Committing
   * without one imports the people and silently discards every answer, and the
   * import still reports success. Say so here, while the staff member can still
   * publish the form instead of finding out weeks later.
   */
  const carriesAttendeeAnswers = validRows.some((row) => Boolean(row.data.attendees));
  const publishedFormVersion = carriesAttendeeAnswers
    ? await getPrisma().registrationFormVersion.findFirst({
        where: { form: { eventId }, status: "PUBLISHED" },
        select: { id: true },
      })
    : null;
  // Carried once, on the first row that has attendee answers, so a 45-row
  // bundle does not repeat the same sentence 45 times in the exception list.
  const attendeeAnswerWarningRow = carriesAttendeeAnswers && !publishedFormVersion
    ? input.rows.find((row) => Boolean(row.data?.attendees))
    : undefined;

  const analyzedRows = input.rows.map((row) => {
    const warnings = [...row.warnings];
    const errors = [...row.errors];
    let proposedAction = "ERROR";
    let matchedPersonId: string | null = null;
    let matchedRegistrationId: string | null = null;
    let differences: Array<{ field: string; source: string | number | null; target: string | number | null }> = [];
    if (row.data) {
      if (row === attendeeAnswerWarningRow) {
        warnings.push(
          "This event has no published registration form version, so imported attendee answers — meals, shirt sizes, and ranked seminar choices — will not be viewable on the registration. Publish the form before committing.",
        );
      }
      const registration = registrationByCode.get(row.data.confirmationCode);
      const emailMatch = row.data.email ? personByEmail.get(row.data.email) : null;
      matchedPersonId = registration?.accountHolderPersonId ?? emailMatch?.id ?? null;
      matchedRegistrationId = registration?.id ?? null;
      if (registration && emailMatch && emailMatch.id !== registration.accountHolderPersonId) {
        errors.push("The source email belongs to a different person than the matched confirmation code.");
      }
      if (emailMatch && (emailMatch.firstName !== row.data.firstName || emailMatch.lastName !== row.data.lastName)) {
        warnings.push(`Email matched existing person ${formatPersonName(emailMatch)}; review the name difference.`);
      }
      if (registration?.staffInvitation) {
        // A registration made through a personal staff, pastor or volunteer link (#804) is $0 and moves only through the
        // office's approval, so a legacy file may not change its status, amount or people. The row is flagged and skipped.
        errors.push("This confirmation code belongs to a staff, pastor or volunteer registration made through a personal invitation link. The import does not change those; the office manages them from Staff invitations.");
      } else if (registration && importWouldReinstate(registration.status, row.data.status)) {
        errors.push(importReinstateRefusal(row.data.confirmationCode, registration.status));
      } else if (registration) {
        differences = differencesFor(row.data, registration);
        if (row.data.attendees) {
          differences.push({
            field: "legacyDetails",
            source: `${row.data.attendees.length} attendee WR26 bundle`,
            target: `${registration.attendees.length} current attendee record${registration.attendees.length === 1 ? "" : "s"}`,
          });
        }
        proposedAction = differences.length === 0 ? "SKIP" : "UPDATE";
      } else {
        proposedAction = "CREATE";
        if (emailMatch) warnings.push("An existing person will be reused for this new event registration.");
      }
    }
    if (errors.length > 0) proposedAction = "ERROR";
    const status = errors.length > 0 ? ImportRecordStatus.ERROR : warnings.length > 0 ? ImportRecordStatus.WARNING : ImportRecordStatus.READY;
    return { ...row, warnings: [...new Set(warnings)], errors: [...new Set(errors)], proposedAction, matchedPersonId, matchedRegistrationId, differences, status };
  });

  const sourceTotals = validRows.reduce((totals, row) => {
    totals.totalAmountCents += row.data.totalAmountCents;
    totals.statuses[row.data.status] = (totals.statuses[row.data.status] ?? 0) + 1;
    return totals;
  }, { rows: validRows.length, totalAmountCents: 0, statuses: {} as Record<string, number> });
  const warningCount = analyzedRows.filter((row) => row.warnings.length > 0).length;
  const errorCount = analyzedRows.filter((row) => row.errors.length > 0).length;
  const skippedCount = analyzedRows.filter((row) => row.proposedAction === "SKIP").length;

  try {
    const run = await getPrisma().importRun.create({
      data: {
        eventId,
        startedByUserId: actorUserId,
        sourceSystem,
        sourceRunKey,
        fileName,
        sourceChecksum: checksum,
        status: ImportRunStatus.PENDING,
        recordsSkipped: skippedCount,
        warnings: warningCount,
        errors: errorCount,
        summary: { headers: input.headers, sourceTotals, targetBefore, productionSource: false, readOnlySource: true, ...input.extraSummary },
        records: {
          create: analyzedRows.map((row) => ({
            sourceRow: row.sourceRow,
            sourceRecordKey: row.data?.sourceId || `row-${row.sourceRow}`,
            confirmationCode: row.data?.confirmationCode || null,
            status: row.status,
            proposedAction: row.proposedAction,
            matchedPersonId: row.matchedPersonId,
            matchedRegistrationId: row.matchedRegistrationId,
            rawSnapshot: row.raw,
            normalizedData: row.data ?? Prisma.JsonNull,
            differences: row.differences,
            warnings: row.warnings,
            errors: row.errors,
          })),
        },
      },
    });
    return { run: (await getImportRun(eventId, run.id))!, reused: false };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const duplicate = await getPrisma().importRun.findUnique({ where: { sourceSystem_sourceRunKey: { sourceSystem, sourceRunKey } } });
      if (duplicate) return { run: (await getImportRun(eventId, duplicate.id))!, reused: true };
    }
    throw error;
  }
}

export async function previewCsvImport(eventId: string, actorUserId: string, fileName: string, csvText: string) {
  const identity = createImportSnapshotIdentity(eventId, csvText);
  const parsed = parseImportCsv(csvText);
  return previewImportRows({
    eventId,
    actorUserId,
    fileName,
    sourceSystem: SOURCE_SYSTEM,
    ...identity,
    ...parsed,
  });
}

export async function previewWr26BundleImport(
  eventId: string,
  actorUserId: string,
  files: Wr26BundleFile[],
) {
  const bundle = parseWr26Bundle(files, eventId);
  return previewImportRows({
    eventId,
    actorUserId,
    fileName: bundle.fileName,
    sourceSystem: WR26_BUNDLE_SOURCE_SYSTEM,
    checksum: bundle.checksum,
    sourceRunKey: bundle.sourceRunKey,
    headers: bundle.headers,
    rows: bundle.rows,
    extraSummary: { wr26Bundle: bundle.summary },
  });
}

function importedAttendees(data: NormalizedImportData) {
  return data.attendees ?? [{
    sourceId: data.sourceId,
    firstName: data.firstName,
    lastName: data.lastName,
    email: data.email,
    phone: data.phone,
    attendeeType: data.attendeeType,
    profileSnapshot: {},
    formResponses: {},
  }];
}

async function syncImportedDetails(
  tx: Prisma.TransactionClient,
  eventId: string,
  registrationId: string,
  data: NormalizedImportData,
  people: Awaited<ReturnType<typeof personUseBatch>>,
  contactForRegistration: ReturnType<typeof contactFromRow> | null,
) {
  const registration = await tx.registration.findUnique({
    where: { id: registrationId },
    include: {
      accountHolderPerson: true,
      attendees: { orderBy: { position: "asc" }, include: { person: { select: { firstName: true, lastName: true, phone: true } } } },
      publicFormSubmission: true,
    },
  });
  if (!registration) throw new ImportOperationError("IMPORT_CONFLICT", `Registration ${data.confirmationCode} no longer exists.`);
  // A row that carries a payment or a refund is refused for a Closed event, so the whole commit rolls back; checked in this
  // transaction, before anything is written.
  if (data.payment || (data.refunds?.length ?? 0) > 0) await assertEventOpenForMoney(tx, eventId, "staff");

  // A blank cell never clears a stored contact value.
  const contactSnapshot = {
    ...jsonObject(registration.contactSnapshot),
    ...Object.fromEntries(Object.entries(data.contactSnapshot ?? {}).filter(([, value]) => value !== "" && value !== null)),
    ...(contactForRegistration ?? {}),
    sourceId: data.sourceId,
  };
  if (data.legacyHistory) {
    Object.assign(contactSnapshot, { legacyHistory: data.legacyHistory as unknown as Prisma.InputJsonValue });
  }
  await tx.registration.update({
    where: { id: registrationId },
    data: { contactSnapshot },
  });
  for (const promo of data.legacyPromoCodes ?? []) {
    const maximumUses = promo.maximumUses === null
      ? null
      : Math.max(promo.maximumUses, promo.redeemedCount);
    await tx.promoCode.upsert({
      where: {
        eventId_normalizedCode: {
          eventId,
          normalizedCode: promo.code.trim().toUpperCase(),
        },
      },
      update: {
        code: promo.code,
        isActive: promo.isActive,
        discountType: promo.discountType,
        discountValue: promo.discountValue,
        endsOn: promo.endsOn,
        minimumSubtotalCents: promo.minimumSubtotalCents,
        maximumUses,
        redeemedCount: promo.redeemedCount,
      },
      create: {
        eventId,
        code: promo.code,
        normalizedCode: promo.code.trim().toUpperCase(),
        isActive: promo.isActive,
        discountType: promo.discountType,
        discountValue: promo.discountValue,
        endsOn: promo.endsOn,
        minimumSubtotalCents: promo.minimumSubtotalCents,
        maximumUses,
        redeemedCount: promo.redeemedCount,
      },
    });
  }

  const existingBySourceId = new Map(registration.attendees.flatMap((attendee) => {
    const sourceId = jsonObject(attendee.profileSnapshot).sourceId;
    return typeof sourceId === "string" ? [[sourceId, attendee] as const] : [];
  }));
  const usedPersonIds = new Set<string>();
  const syncedAttendees: Array<{ id: string; sourceId: string }> = [];
  for (const [position, attendee] of importedAttendees(data).entries()) {
    const existing = existingBySourceId.get(attendee.sourceId)
      ?? (data.attendees ? registration.attendees[position] : registration.attendees[0]);
    let personId = existing?.personId ?? null;
    let samePersonRenamed = false;
    const storedProfile = existing ? jsonObject(existing.profileSnapshot) : {};
    if (existing && personId) {
      // A Person also used elsewhere is not renamed: a new name gets its own Person, as an amendment does.
      const renamed = !existing.person
        || existing.person.firstName !== attendee.firstName || existing.person.lastName !== attendee.lastName;
      const changed = renamed || Boolean(attendee.phone && existing.person?.phone !== attendee.phone);
      // After a staff substitution the row holds the replacement, so a name from the sheet is not their correction.
      const substituted = storedProfile.identityUpdatedBy === "STAFF_ATTENDEE_SUBSTITUTION";
      if (renamed && substituted) await dropSessionSignups(tx, existing.id);
      if (changed && await people.isOnlyOwn(personId, { attendeeId: existing.id, ownRegistrationId: registrationId })) {
        await tx.person.update({
          where: { id: personId },
          data: {
            firstName: attendee.firstName,
            lastName: attendee.lastName,
            ...(attendee.phone ? { phone: attendee.phone } : {}),
          },
        });
      } else if (existing.person && renamed) {
        // The same sheet row with a corrected name is the same human; a match by position alone may not be.
        samePersonRenamed = !substituted && existingBySourceId.has(attendee.sourceId);
        people.changed(personId);
        const fromPersonId = personId;
        personId = (await tx.person.create({
          data: { firstName: attendee.firstName, lastName: attendee.lastName, phone: attendee.phone || null },
        })).id;
        // A renamed source attendee is the same human, so their group rules (#89) follow. A row only matched by its
        // position may be someone else, and so is a staff substitute the source now renames back: both are left alone.
        if ((!data.attendees || existingBySourceId.has(attendee.sourceId)) && storedProfile.identityUpdatedBy !== "STAFF_ATTENDEE_SUBSTITUTION") {
          await carryRulesToReplacedPerson(tx, { eventId, attendeeId: existing.id, fromPersonId, toPersonId: personId });
        }
      }
    } else {
      const emailMatch = attendee.email
        ? await tx.person.findUnique({ where: { normalizedEmail: attendee.email } })
        : null;
      const canReuseEmailMatch = emailMatch
        && emailMatch.firstName === attendee.firstName
        && emailMatch.lastName === attendee.lastName
        && !usedPersonIds.has(emailMatch.id);
      const person = canReuseEmailMatch
        ? emailMatch
        : await tx.person.create({
            data: {
              firstName: attendee.firstName,
              lastName: attendee.lastName,
              normalizedEmail: emailMatch ? null : attendee.email || null,
              phone: attendee.phone || null,
            },
          });
      personId = person.id;
      people.changed(personId);
    }
    usedPersonIds.add(personId);
    const profileSnapshot = {
      ...storedProfile,
      ...attendee.profileSnapshot,
      sourceId: attendee.sourceId,
      firstName: attendee.firstName,
      lastName: attendee.lastName,
      email: attendee.email || storedProfile.email || null,
      phone: attendee.phone || storedProfile.phone || null,
    };
    const saveExisting = (id: string) => tx.registrationAttendee.update({
      where: { id },
      data: {
        personId,
        attendeeType: attendee.attendeeType,
        position,
        profileSnapshot,
        formResponses: attendee.formResponses,
      },
    });
    const saved = existing
      ? samePersonRenamed
        ? await keepSessionSignups(tx, existing.id, () => saveExisting(existing.id))
        : await saveExisting(existing.id)
      : await tx.registrationAttendee.create({
          data: {
            eventId,
            registrationId,
            personId,
            attendeeType: attendee.attendeeType,
            position,
            profileSnapshot,
            formResponses: attendee.formResponses,
          },
        });
    syncedAttendees.push({ id: saved.id, sourceId: attendee.sourceId });
  }

  let paymentId: string | null = null;
  if (data.payment) {
    const existingPayment = await tx.payment.findFirst({
      where: {
        registrationId,
        externalReference: data.payment.externalReference,
      },
    });
    // Once a payment exists, staff may have corrected its status, method, or
    // received date in the app after the import ran. Re-importing the same
    // (or an updated) sheet must never clobber that correction, so an
    // existing payment is left untouched here; only a payment the importer
    // itself is creating for the first time takes the sheet's values.
    const payment = existingPayment
      ?? await tx.payment.create({
        data: {
          eventId,
          registrationId,
          amount: data.payment.amountCents / 100,
          status: data.payment.status,
          method: data.payment.method,
          externalReference: data.payment.externalReference,
          receivedAt: data.payment.receivedAt ? new Date(data.payment.receivedAt) : null,
        },
      });
    paymentId = payment.id;
  }
  if (paymentId) {
    for (const refund of data.refunds ?? []) {
      const externalReference = `wr26:${refund.sourceId}`;
      const existingRefund = await tx.refund.findFirst({
        where: { paymentId, externalReference },
      });
      if (existingRefund) {
        await tx.refund.update({
          where: { id: existingRefund.id },
          data: {
            amount: refund.amountCents / 100,
            status: refund.status,
            reason: refund.reason || null,
          },
        });
      } else {
        await tx.refund.create({
          data: {
            eventId,
            paymentId,
            amount: refund.amountCents / 100,
            status: refund.status,
            externalReference,
            reason: refund.reason || null,
          },
        });
      }
    }
  }

  if (data.waitlist) {
    const existingEntry = await tx.registrationWaitlistEntry.findUnique({
      where: { registrationId },
    });
    const waitlistData = {
      eventId,
      position: data.waitlist.position,
      attendeeCount: syncedAttendees.length,
      status: data.waitlist.status,
      lastBlockedReason: data.waitlist.notes || null,
      joinedAt: data.waitlist.joinedAt ? new Date(data.waitlist.joinedAt) : undefined,
      promotedAt: data.waitlist.promotedAt ? new Date(data.waitlist.promotedAt) : null,
      removedAt: data.waitlist.status === "REMOVED" ? new Date() : null,
    };
    if (existingEntry) {
      await tx.registrationWaitlistEntry.update({
        where: { id: existingEntry.id },
        data: waitlistData,
      });
    } else {
      await tx.registrationWaitlistEntry.create({
        data: { ...waitlistData, registrationId },
      });
    }
  }

  const primaryCheckIn = data.checkIns?.[0];
  if (primaryCheckIn) {
    for (const attendee of syncedAttendees) {
      const active = await tx.checkIn.findFirst({
        where: { registrationAttendeeId: attendee.id, undoneAt: null },
      });
      if (!active) {
        await tx.checkIn.create({
          data: {
            eventId,
            registrationAttendeeId: attendee.id,
            idempotencyKey: `wr26:${primaryCheckIn.sourceId}:${attendee.sourceId}`,
            checkedInAt: new Date(primaryCheckIn.checkedInAt),
          },
        });
      }
    }
  }

  if (data.attendees) {
    const formVersion = await tx.registrationFormVersion.findFirst({
      where: { form: { eventId }, status: "PUBLISHED" },
      orderBy: { publishedAt: "desc" },
    });
    if (formVersion && !registration.publicFormSubmission) {
      const responses = {
        primary_contact_first_name: data.firstName,
        primary_contact_last_name: data.lastName,
        email: data.email,
        phone: data.phone,
        church: String(data.contactSnapshot?.church ?? ""),
        emergency_contact_name: String(data.contactSnapshot?.emergencyContactName ?? ""),
        emergency_contact_phone: String(data.contactSnapshot?.emergencyContactPhone ?? ""),
        special_needs: String(data.contactSnapshot?.specialNeeds ?? ""),
        promo_code: String(data.contactSnapshot?.promoCode ?? ""),
        payment_method: String(data.contactSnapshot?.paymentFormChoice ?? "Pay later"),
      };
      const attendeeResponses = data.attendees.map((attendee, position) => ({
        clientId: `wr26:${attendee.sourceId}`,
        position,
        responses: attendee.formResponses,
        identity: {
          firstName: attendee.firstName,
          lastName: attendee.lastName,
          email: attendee.email || null,
        },
      }));
      const requestHash = createHash("sha256")
        .update(JSON.stringify({ sourceId: data.sourceId, responses, attendees: attendeeResponses }))
        .digest("hex");
      await tx.publicRegistrationSubmission.create({
        data: {
          eventId,
          formVersionId: formVersion.id,
          registrationId,
          idempotencyKey: `${IMPORTED_SUBMISSION_KEY_PREFIX}${data.sourceId}`,
          requestHash,
          responses,
          attendeeResponses,
          pricingSnapshot: {
            sourceSystem: "WR26_GOOGLE_SHEETS",
            imported: true,
            pricingDate: data.submittedAt?.slice(0, 10) ?? null,
            subtotalCents: data.totalAmountCents,
            processingFeeCents: 0,
            totalCents: data.totalAmountCents,
            attendeeCount: data.attendees.length,
            attendeeNames: data.attendees.map((attendee) => (
              formatPersonName(attendee)
            )),
            totalAmountCents: data.totalAmountCents,
          },
        },
      });
    }
  }
}

async function commitImportRunInner(eventId: string, importRunId: string, actorUserId: string) {
  const existing = await loadRun(eventId, importRunId);
  if (!existing) throw new ImportOperationError("IMPORT_NOT_FOUND", "That import preview no longer exists.");
  if (existing.status === ImportRunStatus.COMPLETED) return serializeRun(existing);
  // A FAILED run (a commit that rolled back, #1379) stays committable: a re-upload of the same file reuses this run.
  if (existing.status !== ImportRunStatus.PENDING && existing.status !== ImportRunStatus.FAILED) throw new ImportOperationError("IMPORT_NOT_READY", "This import is not ready to commit.");
  if (existing.records.some((record) => record.status === ImportRecordStatus.ERROR)) {
    throw new ImportOperationError("IMPORT_HAS_ERRORS", "Resolve the preview errors before committing this import.");
  }
  if (existing.records.some((record) => (
    record.normalizedData
    && hasInvalidLegacyPromoData(normalizedData(record.normalizedData))
  ))) {
    throw new ImportOperationError(
      "IMPORT_NOT_READY",
      "This preview was created by an older WR26 importer that could not read formatted promo-code amounts. Upload the same CSV bundle again to create a corrected preview.",
    );
  }

  const touchedRegistrationIds = new Set<string>();
  // Set only when this call's own claim lost to another commit, so that commit's run is never marked FAILED (#1379).
  let lostClaim = false;
  try {
  await getPrisma().$transaction(async (tx) => {
    const claimed = await tx.importRun.updateMany({ where: { id: importRunId, eventId, status: { in: [ImportRunStatus.PENDING, ImportRunStatus.FAILED] } }, data: { status: ImportRunStatus.RUNNING } });
    if (claimed.count !== 1) {
      lostClaim = true;
      throw new ImportOperationError("IMPORT_CONFLICT", "Another commit is already processing this import.");
    }
    let created = 0;
    let updated = 0;
    let skipped = 0;
    // The staff actor snapshot for ledger entries, looked up once for the whole import (#117).
    const ledgerActor = await staffLedgerActor(tx, actorUserId);

    // Everyone the updated rows may rename is looked up together, not once per row.
    const updatedIds = existing.records.flatMap((record) => (record.proposedAction === "UPDATE" && record.matchedRegistrationId ? [record.matchedRegistrationId] : []));
    const current = updatedIds.length
      ? await tx.registration.findMany({ where: { id: { in: updatedIds }, eventId }, select: { accountHolderPersonId: true, attendees: { select: { personId: true } } } })
      : [];
    const people = await personUseBatch(tx, current.flatMap((row) => [row.accountHolderPersonId, ...row.attendees.map((attendee) => attendee.personId)]));
    const reusedIds = existing.records.flatMap((record) => (record.proposedAction === "CREATE" && record.matchedPersonId ? [record.matchedPersonId] : []));
    const reused = new Map((reusedIds.length
      ? await tx.person.findMany({ where: { id: { in: reusedIds } }, select: { id: true, firstName: true, lastName: true, normalizedEmail: true, phone: true } })
      : []).map((person) => [person.id, person]));

    for (const record of existing.records.sort((left, right) => left.sourceRow - right.sourceRow)) {
      const data = normalizedData(record.normalizedData);
      // Set when the row's contact details belong on this registration and not on the shared Person.
      let contactForRegistration: ReturnType<typeof contactFromRow> | null = null;
      let contactWarning = false;
      let registrationId = record.matchedRegistrationId;
      let finalStatus: ImportRecordStatus = ImportRecordStatus.SKIPPED;
      if (record.proposedAction === "CREATE") {
        let personId = record.matchedPersonId;
        let existingContact = personId ? reused.get(personId) : undefined;
        if (!personId) {
          const person = data.email
            ? await tx.person.upsert({
                where: { normalizedEmail: data.email },
                update: {},
                create: { firstName: data.firstName, lastName: data.lastName, normalizedEmail: data.email, phone: data.phone || null },
              })
            : await tx.person.create({ data: { firstName: data.firstName, lastName: data.lastName, phone: data.phone || null } });
          personId = person.id;
          existingContact = person;
        }
        if (existingContact && contactDiffers(data, existingContact)) {
          contactForRegistration = contactFromRow(data);
          contactWarning = true;
        }
        people.changed(personId);
        const registration = await tx.registration.create({
          data: {
            eventId,
            accountHolderPersonId: personId,
            confirmationCode: data.confirmationCode,
            status: data.status,
            totalAmount: data.totalAmountCents / 100,
            submittedAt: data.submittedAt ? new Date(data.submittedAt) : null,
            ...(data.attendees ? {} : {
              attendees: {
                create: {
                  eventId,
                  personId,
                  attendeeType: data.attendeeType,
                  profileSnapshot: {
                    firstName: data.firstName,
                    lastName: data.lastName,
                    email: data.email || null,
                    phone: data.phone || null,
                    sourceId: data.sourceId,
                  },
                },
              },
            }),
          },
        });
        // Shadow ledger (#117): the imported total as one charge. The stored total stays authoritative.
        await appendSubmissionCharge(tx, {
          eventId,
          registrationId: registration.id,
          totalCents: data.totalAmountCents,
          actor: ledgerActor,
          pricingSnapshot: { source: "IMPORT", importRunId },
        });
        registrationId = registration.id;
        finalStatus = ImportRecordStatus.CREATED;
        created += 1;
      } else if (record.proposedAction === "UPDATE" && record.matchedRegistrationId) {
        // Held before anything is read, so a sign-up running now is in the total and the fee sum below (#2428).
        await holdRegistration(tx, eventId, record.matchedRegistrationId);
        const registration = await tx.registration.findFirst({ where: { id: record.matchedRegistrationId, eventId }, include: { accountHolderPerson: true, attendees: { orderBy: { createdAt: "asc" }, take: 1 }, staffInvitation: { select: { id: true } } } });
        if (!registration) throw new ImportOperationError("IMPORT_CONFLICT", `Registration ${data.confirmationCode} changed after preview.`);
        if (registration.staffInvitation) throw new ImportOperationError("IMPORT_CONFLICT", `Registration ${data.confirmationCode} is a staff invitation registration, which an import does not change.`);
        // The preview refuses this too; checked again because the registration may have changed since (#880).
        if (importWouldReinstate(registration.status, data.status)) throw new ImportOperationError("IMPORT_CONFLICT", importReinstateRefusal(data.confirmationCode, registration.status));
        // The contact's Person is left alone when other registrations or records use it, and a blank cell clears nothing.
        const personDiffers = contactDiffers(data, registration.accountHolderPerson);
        const ownContact = personDiffers
          && await people.isOnlyOwn(registration.accountHolderPersonId, { attendeeId: null, ownRegistrationId: registration.id });
        if (ownContact) {
          await tx.person.update({ where: { id: registration.accountHolderPersonId }, data: { firstName: data.firstName, lastName: data.lastName, ...(data.email ? { normalizedEmail: data.email } : {}), ...(data.phone ? { phone: data.phone } : {}) } });
        }
        contactWarning = personDiffers && !ownContact;
        const savedContact = jsonObject(registration.contactSnapshot);
        if (contactWarning || ["firstName", "lastName", "email", "phone"].some((key) => key in savedContact)) {
          contactForRegistration = contactFromRow(data);
        }
        // An update that cancels (or waitlists) an active registration takes its picks off every instructor's class list (#1098).
        if (["SUBMITTED", "CONFIRMED"].includes(registration.status) && !["SUBMITTED", "CONFIRMED"].includes(data.status as string)) {
          await recordRegistrationClassChanges(tx, registration.id, "LEFT");
        }
        // As a normal cancel or waitlist move does, give the registration's option seats back.
        if (data.status === "CANCELLED" || data.status === "WAITLISTED") {
          await tx.registrationCapacityReservation.updateMany({ where: { registrationId: registration.id, releasedAt: null }, data: { releasedAt: new Date() } });
        }
        // Session fees (#2428) sit on top of the sheet's total, which knows nothing of them.
        const sessionFees = await tx.registrationAdjustment.aggregate({ where: { registrationId: registration.id, kind: "SESSION_FEE" }, _sum: { amountCents: true } });
        const totalCents = Math.max(data.totalAmountCents + (sessionFees._sum.amountCents ?? 0), 0);
        await tx.registration.update({ where: { id: registration.id }, data: { status: data.status, totalAmount: totalCents / 100, submittedAt: data.submittedAt ? new Date(data.submittedAt) : null } });
        await appendTotalChange(tx, {
          eventId,
          registrationId: registration.id,
          previousTotalCents: moneyToCents(registration.totalAmount),
          finalTotalCents: totalCents,
          sourceType: "IMPORT_UPDATE",
          sourceId: record.id,
          actor: ledgerActor,
          pricingSnapshot: { importRunId },
        });
        if (!data.attendees && registration.attendees[0]) {
          const { identityUpdatedBy, identityOperationId, email: storedEmail, phone: storedPhone } = jsonObject(registration.attendees[0].profileSnapshot);
          await tx.registrationAttendee.update({ where: { id: registration.attendees[0].id }, data: { attendeeType: data.attendeeType, profileSnapshot: { ...(identityUpdatedBy ? { identityUpdatedBy, identityOperationId } : {}), firstName: data.firstName, lastName: data.lastName, email: data.email || storedEmail || null, phone: data.phone || storedPhone || null, sourceId: data.sourceId } } });
        }
        finalStatus = ImportRecordStatus.UPDATED;
        updated += 1;
      } else {
        skipped += 1;
      }
      if (
        registrationId
        && (record.proposedAction === "CREATE" || record.proposedAction === "UPDATE")
      ) {
        await syncImportedDetails(tx, eventId, registrationId, data, people, contactForRegistration);
        // A changed status or person can have dropped session sign-ups, or brought the registration back (#2428).
        await reconcileSessionFees(tx, { eventId, registrationId, actorUserId });
        touchedRegistrationIds.add(registrationId);
      }
      await tx.importRecord.update({ where: { id: record.id }, data: {
        status: finalStatus,
        committedEntityId: registrationId,
        ...(contactWarning ? { warnings: [...jsonStrings(record.warnings), SHARED_CONTACT_WARNING] } : {}),
      } });
    }

    const targetAfter = await getEventTotals(tx, eventId);
    const previousSummary = jsonObject(existing.summary);
    await tx.importRun.update({
      where: { id: importRunId },
      data: {
        status: ImportRunStatus.COMPLETED,
        recordsCreated: created,
        recordsUpdated: updated,
        recordsSkipped: skipped,
        completedAt: new Date(),
        summary: {
          ...previousSummary,
          targetAfter,
          reconciliation: {
            registrationDifference: targetAfter.registrations - Number(jsonObject(previousSummary.targetBefore ?? null).registrations ?? 0),
            attendeeDifference: targetAfter.attendees - Number(jsonObject(previousSummary.targetBefore ?? null).attendees ?? 0),
          },
        },
      },
    });
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "STAGING_IMPORT_COMPLETED",
        entityType: "ImportRun",
        entityId: importRunId,
        correlationId: randomUUID(),
        summary: `Committed local staging import ${existing.fileName ?? importRunId}: ${created} created, ${updated} updated, ${skipped} unchanged.`,
        metadata: { created, updated, skipped, sourceSystem: SOURCE_SYSTEM, productionWrite: false },
      },
    });
  // A full-size file writes every row in this one transaction, so it is given more than the usual time.
  }, { timeout: 90_000 });
  } catch (error) {
    // The transaction rolled the run back to PENDING. Record the failure so it shows on the System report and
    // operational health (#1379); only a run still PENDING is touched, and a failure here never hides the real error.
    // A commit refused because the event is Closed leaves the run as it was, so it can be committed after a reopen.
    if (!lostClaim && !(error instanceof EventClosedError)) {
      try {
        await getPrisma().importRun.updateMany({ where: { id: importRunId, eventId, status: ImportRunStatus.PENDING }, data: { status: ImportRunStatus.FAILED } });
      } catch (markError) {
        logError("Could not record a failed import commit", markError, { importRunId });
      }
    }
    throw error;
  }

  // #527: imported people on the Sterling Volunteers list are matched after commit; best effort.
  await refreshBackgroundCheckMatchesForRegistrations(touchedRegistrationIds);
  return (await getImportRun(eventId, importRunId))!;
}

export async function listImportExceptions(eventId: string, importRunId: string) {
  const run = await loadRun(eventId, importRunId);
  if (!run) throw new ImportOperationError("IMPORT_NOT_FOUND", "That import run was not found.");
  return run.records
    .filter((record) => jsonStrings(record.errors).length > 0 || jsonStrings(record.warnings).length > 0)
    .sort((left, right) => left.sourceRow - right.sourceRow)
    .map((record) => ({
      sourceRow: record.sourceRow,
      sourceRecordKey: record.sourceRecordKey,
      confirmationCode: record.confirmationCode ?? "",
      action: record.proposedAction,
      errors: jsonStrings(record.errors).join(" | "),
      warnings: jsonStrings(record.warnings).join(" | "),
    }));
}

export { CsvImportError };

export const commitImportRun: typeof commitImportRunInner = (...args) => withClassChangeKick(() => commitImportRunInner(...args));

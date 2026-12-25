import "server-only";

import { logError } from "@/lib/logger";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { countFormUploadsForPerson, countFormUploadsOnRegistrationsOf, type RegistrationToCheck } from "@/modules/form-uploads/repository";
import { previewPersonRecords, type PersonRecordSummary } from "@/modules/people/anonymization-records";
import { auditCrossEventIdentityRead } from "@/modules/people/identity-read-audit";
import { ANONYMIZATION_REFERENCE_MIN_LENGTH, anonymizePerson, PersonAnonymizationError } from "@/modules/people/anonymization";
import { listMergedRecordIds } from "@/modules/people/person-merge-repository";

/**
 * The system administrator screen for an approved anonymization request (#1519). The caller has already passed
 * `requirePersonAnonymizationPermission`; nothing here decides who may call. The replacement itself is
 * `anonymizePerson` (unchanged): this file only finds the person, shows what will change, and checks the typed
 * confirmation and the reason before calling it.
 */

export const ANONYMIZATION_CONFIRMATION_WORD = "ANONYMIZE";
export const ANONYMIZATION_SEARCH_MAX_LENGTH = 100;
export const ANONYMIZATION_SEARCH_LIMIT = 20;

export type AnonymizationSearchResult = { personId: string; name: string; email: string | null; anonymized: boolean };

export type AnonymizationPreview = {
  personId: string;
  anonymized: boolean;
  current: { name: string; email: string | null; phone: string | null };
  /** Registrations attached to this person; they stay. */
  registrationCount: number;
  /** Uploaded form files that will be deleted, those a retention hold keeps, and those on shared registrations. */
  formFiles: { toDelete: number; keptOnHold: number; onSharedRegistrations: number; registrationsToCheck: RegistrationToCheck[] };
  /** Club records that will be removed, and what a legal hold keeps. */
  records: PersonRecordSummary;
  /** Records merged with this one that are not anonymized yet; nothing of theirs is changed here. */
  mergedRecords: MergedRecords;
};

export type MergedRecords = { count: number; formFiles: number };

/** Other records merged with this person that still need anonymizing, and how many files are on their registrations. */
async function mergedRecordsToAnonymize(personId: string): Promise<MergedRecords> {
  const others = (await listMergedRecordIds(personId)).filter((id) => id !== personId);
  if (others.length === 0) return { count: 0, formFiles: 0 };
  const remaining = await getPrisma().person.findMany({ where: { id: { in: others }, anonymizedAt: null }, select: { id: true } });
  if (remaining.length === 0) return { count: 0, formFiles: 0 };
  return { count: remaining.length, formFiles: await countFormUploadsOnRegistrationsOf(remaining.map((row) => row.id)) };
}

export class AnonymizationScreenError extends Error {
  constructor(readonly code: "NOT_FOUND" | "CONFIRMATION_MISMATCH" | "INVALID_REASON", message: string) {
    super(message);
    this.name = "AnonymizationScreenError";
  }
}

export function normalizeAnonymizationQuery(raw: string) {
  return raw.trim().replace(/\s+/g, " ").slice(0, ANONYMIZATION_SEARCH_MAX_LENGTH);
}

/**
 * Finds people by name or email, as you type (docs/SITE-RULES.md S1, S2, S4). An empty search lists the first people in
 * name order; each space-separated word must match the first name, last name or email, so "First Last" finds one
 * person. Every search is written to the identity read audit (ids and query length only, never the words).
 */
export async function searchPeopleForAnonymization(actorUserId: string, rawQuery: string) {
  const query = normalizeAnonymizationQuery(rawQuery);
  const words = query.split(" ").filter((word) => word !== "");
  const rows = await getPrisma().person.findMany({
    where: {
      AND: words.map((word) => {
        const contains = { contains: word, mode: "insensitive" as const };
        return { OR: [{ firstName: contains }, { lastName: contains }, { normalizedEmail: contains }] };
      }),
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
    take: ANONYMIZATION_SEARCH_LIMIT,
    select: { id: true, firstName: true, lastName: true, normalizedEmail: true, anonymizedAt: true },
  });
  await auditCrossEventIdentityRead({
    actorUserId,
    surface: "ANONYMIZATION_PERSON_SEARCH",
    resultIds: rows.map((row) => row.id),
    extra: { queryLength: query.length },
  });
  const results: AnonymizationSearchResult[] = rows.map((row) => ({
    personId: row.id,
    name: formatPersonName(row),
    email: row.normalizedEmail,
    anonymized: row.anonymizedAt !== null,
  }));
  return { results, limit: ANONYMIZATION_SEARCH_LIMIT };
}

/** One person's name, email and phone and how many registrations stay attached, audited before they are returned. */
export async function openPersonForAnonymization(actorUserId: string, personId: string): Promise<AnonymizationPreview> {
  const row = await getPrisma().person.findUnique({
    where: { id: personId },
    select: {
      id: true, firstName: true, lastName: true, normalizedEmail: true, phone: true, anonymizedAt: true,
      _count: { select: { heldRegistrations: true } },
    },
  });
  if (!row) throw new AnonymizationScreenError("NOT_FOUND", "That person was not found.");
  await auditCrossEventIdentityRead({
    actorUserId,
    surface: "ANONYMIZATION_PERSON_OPENED",
    entityId: row.id,
    resultIds: [row.id],
  });
  return {
    personId: row.id,
    anonymized: row.anonymizedAt !== null,
    current: { name: formatPersonName(row), email: row.normalizedEmail, phone: row.phone },
    registrationCount: row._count.heldRegistrations,
    formFiles: await countFormUploadsForPerson(row.id),
    records: await previewPersonRecords(getPrisma(), row.id),
    mergedRecords: await mergedRecordsToAnonymize(row.id),
  };
}

/**
 * Carries out the request. The reason is required and kept with the anonymization record (it is the service's
 * approval reference and is never put in the audit log); the typed word must match exactly. The service writes the
 * audit entry and the record in one transaction, and checks the system administrator again.
 */
export async function anonymizePersonFromScreen(input: { actorUserId: string; personId: string; reason: string; confirmation: string }) {
  const reason = input.reason.trim();
  if (reason.length < ANONYMIZATION_REFERENCE_MIN_LENGTH) {
    throw new AnonymizationScreenError("INVALID_REASON", `A reason of at least ${ANONYMIZATION_REFERENCE_MIN_LENGTH} characters is required.`);
  }
  if (input.confirmation.trim() !== ANONYMIZATION_CONFIRMATION_WORD) {
    throw new AnonymizationScreenError("CONFIRMATION_MISMATCH", `Type ${ANONYMIZATION_CONFIRMATION_WORD} exactly to confirm.`);
  }
  const result = await anonymizePerson({ personId: input.personId, approvedByUserId: input.actorUserId, approvalReference: reason });
  // The anonymization has committed, so a failed lookup must not report it as failed.
  let mergedRecords: MergedRecords | null = null;
  try {
    mergedRecords = await mergedRecordsToAnonymize(result.personId);
  } catch (error) {
    logError("Could not check merged records after anonymization", error);
  }
  return { ...result, mergedRecords };
}

export { PersonAnonymizationError };

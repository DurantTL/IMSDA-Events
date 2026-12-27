import "server-only";

import { clearOverrideReasonsForPerson } from "@/modules/attendee-groups/person-records";
import { randomUUID } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clearExhibitorLeadsForPerson } from "@/modules/exhibitor-leads/anonymize";
import { clearNetworkingForPerson } from "@/modules/networking/anonymize";
import { removeProfilePhotosForPerson } from "@/modules/profile-photos/repository";
import { removeMemberPhotosForPerson } from "@/modules/profile-photos/member-photos";
import { markEventPhotosForRemoval, removeMarkedEventPhotos } from "@/modules/event-photos/erasure";
import { removeClubFormFilesForPerson } from "@/modules/club-forms/files";
import { removeClubChatPushForPerson } from "@/modules/club-chat/push-removal";
import { removeCommunityVotesAndMentionsForPerson } from "@/modules/community/erasure";
import { removeFormUploadsForPerson } from "@/modules/form-uploads/repository";
import { lockRetentionHoldsForRemoval } from "@/modules/legal-holds/removal-guard";
import { erasePersonRecords, PersonRecordsBusyError, removedPersonRecords, type PersonRecordSummary } from "@/modules/people/anonymization-records";
import { isDisclosureAllowed, staffIdentityAudience } from "@/modules/people/disclosure-matrix";

/**
 * Anonymization, not erasure (#127): an approved deletion request replaces a
 * person's personal fields and keeps the person row, so financial records,
 * consent and acknowledgment evidence, registrations and audit history stay
 * attached to the (now anonymous) person.
 *
 * This is deliberately a separate file and is not imported by the merge
 * module, and nothing in a merge function or route calls it. Its only caller
 * is the system administrator screen (`anonymization-staff.ts`, #1519), for
 * an approved, human-run request. The field list below is the single declared place that
 * says what counts as personal on `Person` (the ADR's list can change it here).
 */
export const PERSON_ANONYMIZED_FIELDS = ["firstName", "lastName", "normalizedEmail", "phone"] as const;

export type PersonAnonymizedField = (typeof PERSON_ANONYMIZED_FIELDS)[number];

export const PERSON_ANONYMIZED_REPLACEMENTS = {
  firstName: "Anonymized",
  lastName: "Person",
  normalizedEmail: null,
  phone: null,
} as const satisfies Record<PersonAnonymizedField, string | null>;

export const ANONYMIZATION_REFERENCE_MIN_LENGTH = 5;

export class PersonAnonymizationError extends Error {
  constructor(
    public readonly code: "NOT_FOUND" | "INVALID_REFERENCE" | "APPROVER_NOT_ALLOWED" | "SIGNUP_BEING_DECIDED",
    message: string,
  ) {
    super(message);
    this.name = "PersonAnonymizationError";
  }
}

export type AnonymizePersonInput = {
  personId: string;
  /** The system administrator who approved the deletion request. */
  approvedByUserId: string;
  /** Where the approval is recorded (a request number or short note). Stored, never put in the audit log. */
  approvalReference: string;
};

/**
 * Anonymizes the declared personal fields of one person. Idempotent: a person
 * already anonymized is returned unchanged with `alreadyAnonymized: true` and
 * writes nothing to those. Changes the `Person` row, clears a youth account's copy (parent address, birth date), and
 * removes the person's parent sign-ups, roster contacts, live health record and open health links except what a legal hold
 * keeps (`anonymization-records.ts`, on a repeat call too), plus the anonymization record and audit entries; it never
 * reads or changes payments, the ledger, consent or acknowledgment evidence or audit rows. Event photos (#314) read the
 * person's registrations to find the photos and mark them for removal, on a repeat call too.
 *
 * After the commit it also deletes the person's photos, and uploaded form files on registrations with nobody else on them
 * (files on a retention hold, and on shared registrations, are kept); `formFiles` in the result counts them, and is null
 * when they could not be looked up (the retention sweep retries).
 */
export async function anonymizePerson(input: AnonymizePersonInput) {
  const approvalReference = input.approvalReference.trim();
  if (approvalReference.length < ANONYMIZATION_REFERENCE_MIN_LENGTH) {
    throw new PersonAnonymizationError("INVALID_REFERENCE", "An approval reference of at least five characters is required.");
  }

  const result = await getPrisma().$transaction(async (tx) => {
    // First statement: a hold placed at the same moment lands before this transaction reads, or waits for it.
    await lockRetentionHoldsForRemoval(tx);
    // The same lock merge and unmerge take (kept as a literal so this file stays free of merge imports), so an
    // anonymization cannot commit between a merge's anonymized check and the merge's own commit.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('person-merge', 0))`;
    const approver = await tx.user.findUnique({ where: { id: input.approvedByUserId }, select: { globalRole: true } });
    if (!isDisclosureAllowed("ANONYMIZATION_RECORD", staffIdentityAudience(approver ?? {}), "EDIT")) {
      throw new PersonAnonymizationError("APPROVER_NOT_ALLOWED", "Only a system administrator can approve an anonymization.");
    }
    const person = await tx.person.findUnique({ where: { id: input.personId }, select: { id: true, anonymizedAt: true } });
    if (!person) throw new PersonAnonymizationError("NOT_FOUND", "That person was not found.");
    // Before the email address is cleared. Marked here, deleted after the commit and retried by the scheduled sweep (#314).
    await markEventPhotosForRemoval(tx, person.id);
    // A youth account loses the parent address and birth date and stays held: switched off, with an unreadable age.
    await tx.youthAccount.updateMany({
      where: { personId: person.id },
      data: { parentEmail: null, sealedBirthDate: null, parentMessageId: null, tokenHash: null, previousTokenHash: null, linkExpiresAt: null },
    });
    await tx.youthAccount.updateMany({ where: { personId: person.id, switchedOffAt: null }, data: { switchedOffAt: new Date() } });
    // Their quiz links and results (#1702).
    await tx.clubQuizShare.deleteMany({ where: { rosterMember: { personId: person.id } } });
    // Their training course links and completions (#493).
    await tx.trainingCourseLink.deleteMany({ where: { rosterMember: { personId: person.id } } });
    await tx.trainingCourseCompletion.deleteMany({ where: { personId: person.id } });
    // Reasons staff typed about them when overriding a group rule (#89).
    await clearOverrideReasonsForPerson(tx, person.id);
    // Before the name is replaced below, which is what finds a sign-up not linked to the roster.
    const records: PersonRecordSummary = await erasePersonRecords(tx, person.id, new Date()).catch((error: unknown) => {
      if (error instanceof PersonRecordsBusyError) throw new PersonAnonymizationError("SIGNUP_BEING_DECIDED", error.message);
      throw error;
    });
    // Only when something changed: what a hold keeps is shown on the screen, not logged again on every repeat.
    if (removedPersonRecords(records)) {
      await writeAuditLog({
        actorUserId: input.approvedByUserId,
        action: "PERSON_ANONYMIZATION_RECORDS_REMOVED",
        entityType: "Person",
        entityId: person.id,
        correlationId: randomUUID(),
        summary: `Removed club records for anonymized person ${person.id}, keeping any under a legal hold.`,
        metadata: { personId: person.id, removed: records.removed, kept: records.kept, healthLinksTurnedOff: records.healthLinks },
      }, tx);
    }
    if (person.anonymizedAt) return { personId: person.id, alreadyAnonymized: true as const, records };

    const anonymizedAt = new Date();
    // Contact cards this person shared with exhibitors (#87), found before the email is cleared below.
    await clearExhibitorLeadsForPerson(tx, person.id);
    await clearNetworkingForPerson(tx, person.id);
    await removeClubChatPushForPerson(tx, person.id);
    await removeCommunityVotesAndMentionsForPerson(tx, person.id);
    // The guard on anonymizedAt makes two racing requests write once.
    const changed = await tx.person.updateMany({
      where: { id: person.id, anonymizedAt: null },
      data: { ...PERSON_ANONYMIZED_REPLACEMENTS, anonymizedAt },
    });
    if (changed.count === 0) return { personId: person.id, alreadyAnonymized: true as const, records };

    // An anonymous person is not a duplicate to review: close any open candidate that involves them.
    await tx.personMatchCandidate.updateMany({
      where: { state: "OPEN", OR: [{ personAId: person.id }, { personBId: person.id }] },
      data: { state: "SUPERSEDED" },
    });
    await tx.personAnonymization.create({
      data: {
        personId: person.id,
        approvedByUserId: input.approvedByUserId,
        approvalReference,
        fields: [...PERSON_ANONYMIZED_FIELDS],
        anonymizedAt,
      },
    });
    await writeAuditLog({
      actorUserId: input.approvedByUserId,
      action: "PERSON_ANONYMIZED",
      entityType: "Person",
      entityId: person.id,
      correlationId: randomUUID(),
      summary: `Anonymized person ${person.id}.`,
      metadata: { personId: person.id, fields: [...PERSON_ANONYMIZED_FIELDS] },
    }, tx);
    return { personId: person.id, alreadyAnonymized: false as const, records };
  }, { timeout: 15000 });
  // The anonymization has committed. Profile photos of staff accounts linked to this person are deleted too (#1640);
  // it also runs on a repeat call so a failed cleanup can be retried, and never throws, so a file problem cannot undo or fail the anonymization.
  await removeProfilePhotosForPerson(result.personId);
  await removeMemberPhotosForPerson(result.personId);
  await removeMarkedEventPhotos();
  const formFiles = await removeFormUploadsForPerson(result.personId, input.approvedByUserId);
  // Files on conference club forms filled in for them (#2361). Counts only, audited per file.
  await removeClubFormFilesForPerson(result.personId, input.approvedByUserId);
  return { ...result, formFiles };
}

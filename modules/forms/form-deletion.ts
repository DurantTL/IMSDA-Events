import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma, RegistrationFormStatus } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { countFormUploads } from "@/modules/form-uploads/usage";
import { formDeletionBlocker } from "@/modules/forms/form-deletion-domain";
import { FormOperationError, formWriteTransaction } from "@/modules/forms/repository";

type Reader = Prisma.TransactionClient;

async function readDeletionState(db: Reader, eventId: string, formId: string) {
  const form = await db.registrationForm.findFirst({
    where: { id: formId, eventId },
    select: { id: true, name: true, slug: true, versions: { select: { id: true, status: true, publishedAt: true } } },
  });
  if (!form) throw new FormOperationError("FORM_NOT_FOUND", "That registration form was not found.");
  const versionIds = form.versions.map((version) => version.id);
  const onVersion = { formVersionId: { in: versionIds } };
  const submissions = await db.publicRegistrationSubmission.count({ where: onVersion });
  const acknowledgments = await db.acknowledgmentEvidence.count({ where: onVersion });
  const signatures = await db.signatureEvidence.count({ where: onVersion });
  const reservations = await db.registrationCapacityReservation.count({ where: { formId } });
  // People registered through a personal staff invitation have no public submission: the only link back to the form is the
  // version id kept on each attendee's snapshot.
  const invited = versionIds.length === 0 ? 0 : await db.registration.count({
    where: {
      eventId,
      publicFormSubmission: { is: null },
      attendees: { some: { OR: versionIds.map((id) => ({ profileSnapshot: { path: ["formVersionId"], equals: id } })) } },
    },
  });
  const staffDrafts = await db.staffRegistrationDraft.count({ where: { formId } });
  const parentSignUps = await db.clubParentSubmission.count({ where: { eventId, ...onVersion } });
  const uploadedFiles = await countFormUploads(db, eventId, formId);
  const assignmentRuns = await db.programAssignmentRun.count({ where: { formId } });
  // A club's saved draft names no form: club registration opens whichever published form is oldest. So a draft holds only
  // a form that was once offered, and only while no other form is published for the draft to open in.
  let strandedClubDrafts = 0;
  if (form.versions.some((version) => version.publishedAt)) {
    const otherPublished = await db.registrationFormVersion.count({
      where: { status: RegistrationFormStatus.PUBLISHED, formId: { not: formId }, form: { eventId } },
    });
    if (otherPublished === 0) strandedClubDrafts = await db.clubRegistrationDraft.count({ where: { eventId } });
  }
  const blockedReason = formDeletionBlocker({
    isPublished: form.versions.some((version) => version.status === RegistrationFormStatus.PUBLISHED),
    registrations: Math.max(submissions, reservations) + invited,
    signedRecords: acknowledgments + signatures,
    staffDrafts,
    strandedClubDrafts,
    parentSignUps,
    uploadedFiles,
    assignmentRuns,
  });
  return { form, blockedReason };
}

/** What the builder shows before asking: null means the form can be deleted. */
export async function getRegistrationFormDeletionBlocker(eventId: string, formId: string) {
  return (await readDeletionState(getPrisma(), eventId, formId)).blockedReason;
}

/** Deletes a form nothing was built on, under the same row lock as publish, and records who did it. */
export async function deleteRegistrationForm(eventId: string, formId: string, actorUserId: string) {
  try {
    await formWriteTransaction(async (tx) => {
      const { form, blockedReason } = await readDeletionState(tx, eventId, formId);
      if (blockedReason) throw new FormOperationError("FORM_IN_USE", blockedReason);
      await tx.registrationForm.delete({ where: { id: form.id } });
      await tx.auditLog.create({ data: {
        eventId, actorUserId, action: "REGISTRATION_FORM_DELETED", entityType: "RegistrationForm", entityId: form.id,
        correlationId: randomUUID(), summary: `Deleted the form ${form.name} (/${form.slug}).`,
        metadata: { slug: form.slug, versionCount: form.versions.length, productionWrite: false },
      } });
    }, formId, eventId);
  } catch (error) {
    // Something was added between the check and the delete; the database refused to orphan it.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      throw new FormOperationError("FORM_IN_USE", "This form was just used and can no longer be deleted.");
    }
    throw error;
  }
}

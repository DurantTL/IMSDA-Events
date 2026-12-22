import { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { isDeadlockError, isLockTimeoutError } from "@/lib/prisma-errors";
import { currentCorrelationId } from "@/lib/request-context";
import { findEffectiveMembership } from "@/modules/access/club-event-access";
import type { EventRole } from "@/modules/access/permissions";
import {
  EVENT_DELETION_TRANSACTION_MAX_WAIT_MS,
  EVENT_DELETION_TRANSACTION_TIMEOUT_MS,
  decideEventDeletion,
  eventNameConfirmed,
  type EventDeletionAuditMetadata,
  type EventDeletionCounts,
  type EventDeletionFacts,
} from "@/modules/events/deletion";

export class EventDeletionError extends Error {
  constructor(
    public readonly code:
      | "EVENT_NOT_FOUND"
      | "EVENT_DELETE_FORBIDDEN"
      | "EVENT_NAME_MISMATCH"
      | "EVENT_BUSY"
      | "EVENT_DELETE_TIMEOUT",
    message: string,
  ) {
    super(message);
    this.name = "EventDeletionError";
  }
}

type Db = Prisma.TransactionClient;

/** How many of the event's sealed health copies an active legal hold covers. Counts only. */
async function countHeldHealthSnapshots(db: Db, eventId: string) {
  const holds = await db.healthSnapshotHold.findMany({ where: { liftedAt: null }, select: { scope: true, personId: true, eventId: true } });
  if (holds.some((hold) => hold.scope === "EVENT" && hold.eventId === eventId)) return db.healthRecordSnapshot.count({ where: { eventId } });
  const personIds = holds.flatMap((hold) => (hold.scope === "PERSON" && hold.personId ? [hold.personId] : []));
  if (personIds.length === 0) return 0;
  return db.healthRecordSnapshot.count({ where: { eventId, personId: { in: personIds } } });
}

async function loadDeletionFacts(db: Db, eventId: string) {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, name: true, startsAt: true, endsAt: true, isPublished: true, billingMode: true },
  });
  if (!event) return null;
  const inEvent = { eventId };
  const [
    registrations,
    attendees,
    payments,
    succeededPayments,
    openHeldCharges,
    invoices,
    honorEnrollments,
    locations,
    forms,
    messages,
    queuedMessages,
    formSubmissions,
    informationFormResponses,
    imports,
    merchandiseOrders,
    dayPassOrders,
    clubRegistrationDrafts,
    staffRegistrationDrafts,
    communityPosts,
    announcements,
    scholarshipContributions,
    healthSnapshots,
    heldHealthSnapshots,
    heldFormUploads,
    acknowledgmentEvidence,
    acknowledgmentWithdrawals,
    signatureEvidence,
    visitingClubRequests,
    visitingClubInvites,
  ] = await Promise.all([
    db.registration.count({ where: inEvent }),
    db.registrationAttendee.count({ where: inEvent }),
    db.payment.count({ where: inEvent }),
    // Sandbox card payments are test money. Everything else that succeeded
    // (cash, checks, manual entries, production card payments) is real.
    db.payment.count({
      where: { eventId, status: "SUCCEEDED", NOT: { paymentAttempt: { is: { environment: "sandbox" } } } },
    }),
    // So is a production Square payment held as an exception awaiting its refund (#327): the money
    // was taken, and the record holding the evidence must not be deleted with the event.
    db.squareDuplicateCharge.count({
      where: { eventId, status: "OPEN", environment: { not: "sandbox" } },
    }),
    // Organization-billed events invoice each club's submitted registration later.
    event.billingMode === "DEFERRED_ORGANIZATION_INVOICE"
      ? db.clubEventRegistration.count({
          where: { eventId, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } },
        })
      : Promise.resolve(0),
    db.honorEnrollment.count({ where: inEvent }),
    db.eventLocation.count({ where: inEvent }),
    db.registrationForm.count({ where: inEvent }),
    db.messageOutbox.count({ where: inEvent }),
    db.messageOutbox.count({ where: { eventId, status: { in: ["PENDING", "PROCESSING"] } } }),
    db.publicRegistrationSubmission.count({ where: inEvent }),
    // Answers to an event's information forms (#1148) are records of what people said; any one blocks the deletion.
    db.informationFormResponse.count({ where: { form: { eventId } } }),
    db.importRun.count({ where: inEvent }),
    db.merchandiseOrder.count({ where: inEvent }),
    db.dayPassOrder.count({ where: inEvent }),
    db.clubRegistrationDraft.count({ where: inEvent }),
    // Staff-started registrations (#1510) still being entered or sent to the registrant hold typed-in answers; any one blocks.
    db.staffRegistrationDraft.count({ where: { eventId, status: { in: ["OPEN", "HANDED_OFF"] } } }),
    db.communityPost.count({ where: inEvent }),
    db.announcement.count({ where: inEvent }),
    db.scholarshipContribution.count({ where: inEvent }),
    // Sealed health copies (#924): counted here, never opened. A copy under a legal hold (an event hold, or a hold on
    // the person) blocks the deletion; the rest go with the event.
    db.healthRecordSnapshot.count({ where: inEvent }),
    countHeldHealthSnapshots(db, eventId),
    // Uploaded form files (#151) on a retention hold: counted, never opened. Any one blocks the deletion; the rest go with the event.
    db.formUpload.count({ where: { eventId, heldAt: { not: null } } }),
    // Append-only acknowledgment evidence (#150): counted, never opened. Any row blocks the deletion.
    db.acknowledgmentEvidence.count({ where: inEvent }),
    // Append-only withdrawals (#130): counted, never opened. Any row blocks the deletion.
    db.acknowledgmentWithdrawal.count({ where: inEvent }),
    // Append-only typed signatures (#1265): counted, never opened. Any row blocks the deletion.
    // Information form signatures (a form that belongs to this event) are held to the same rule.
    Promise.all([db.signatureEvidence.count({ where: inEvent }), db.informationFormSignatureEvidence.count({ where: { form: inEvent } })]).then(([registration, form]) => registration + form),
    // Visiting clubs (#835, #2292): who asked to come, and who was sent a link. Counted, never opened.
    db.visitingClubRequest.count({ where: inEvent }),
    db.visitingClubInvite.count({ where: inEvent }),
  ]);
  const counts: EventDeletionCounts = {
    registrations,
    attendees,
    payments,
    invoices,
    honorEnrollments,
    locations,
    forms,
    messages,
    queuedMessages,
    formSubmissions,
    informationFormResponses,
    imports,
    merchandiseOrders,
    dayPassOrders,
    clubRegistrationDrafts,
    staffRegistrationDrafts,
    communityPosts,
    announcements,
    realPayments: succeededPayments + openHeldCharges,
    scholarshipContributions,
    healthSnapshots,
    heldHealthSnapshots,
    heldFormUploads,
    acknowledgmentEvidence,
    acknowledgmentWithdrawals,
    signatureEvidence,
    visitingClubRequests,
    visitingClubInvites,
  };
  return { event, facts: { isPublished: event.isPublished, counts } satisfies EventDeletionFacts };
}

/**
 * Prisma's interactive-transaction errors (P2028). "Unable to start a
 * transaction in the given time" is the maxWait: nothing ran, so the event was
 * only busy. Any other P2028 is the transaction outliving its deadline; the
 * rollback removed nothing, but a retry will likely take as long.
 */
function isTransactionStartTimeout(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2028" && /start a transaction/i.test(error.message);
}

function isTransactionDeadlineExceeded(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2028" && !isTransactionStartTimeout(error);
}

export type EventDeletionActorInput = { userId: string; globalRole?: "SYSTEM_ADMIN" | null };

async function actorEventRole(db: Db, actor: EventDeletionActorInput, eventId: string): Promise<EventRole | null> {
  if (actor.globalRole === "SYSTEM_ADMIN") return null;
  // Includes an active Clubs Administrator's EVENT_ADMIN role on a club event (#1643).
  const membership = await findEffectiveMembership(db, actor.userId, eventId);
  return membership && membership.status === "ACTIVE" ? membership.role : null;
}

/** What deleting the event would remove, and whether this actor may do it. */
export async function getEventDeletionPreview(eventId: string, actor: EventDeletionActorInput) {
  const db = getPrisma();
  const loaded = await loadDeletionFacts(db, eventId);
  if (!loaded) return null;
  const decision = decideEventDeletion(
    { globalRole: actor.globalRole, eventRole: await actorEventRole(db, actor, eventId) },
    loaded.facts,
  );
  return {
    eventId,
    name: loaded.event.name,
    isPublished: loaded.facts.isPublished,
    counts: loaded.facts.counts,
    decision,
  };
}

/**
 * Deletes an event and everything it owns in one transaction, in dependency
 * order, so nothing is left orphaned. People, accounts, clubs, background
 * checks and every other record shared with other events are kept.
 *
 * Order matters for two reasons. Several foreign keys inside an event are
 * RESTRICT (a location cannot go while a registration uses it; a template
 * version cannot go while a message points at it), and PostgreSQL checks
 * RESTRICT immediately, even for a row that is itself about to be cascaded.
 * So each referencing side is removed first. And a few keys are SET NULL
 * (webhook records, provider events); those rows would otherwise survive with
 * no owner, so they are deleted explicitly.
 *
 * The transaction gets an explicit long timeout instead of Prisma's 5 s
 * default, and takes a row lock on the event so no registration or payment can
 * slip in between the counts and the delete.
 */
export async function deleteEvent(input: {
  eventId: string;
  actor: EventDeletionActorInput;
  confirmName: string;
}) {
  const prisma = getPrisma();
  try {
    const result = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '10s'");
        // Lock order: the HealthSnapshotHold table first, then the event row. Placing an EVENT hold takes them in
        // this same order, so the two can never wait on each other. Like the retention job, a legal hold placed at
        // this moment either lands before the hold facts are read below or waits until this deletion commits, so a
        // copy is never deleted under a hold placed a moment earlier.
        await tx.$executeRaw`LOCK TABLE "HealthSnapshotHold" IN SHARE MODE`;
        // FOR UPDATE conflicts with the FOR KEY SHARE lock every insert of a
        // child row takes on the event, so writers wait, then fail on the FK.
        await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${input.eventId} FOR UPDATE`;
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = 0");

        const loaded = await loadDeletionFacts(tx, input.eventId);
        if (!loaded) throw new EventDeletionError("EVENT_NOT_FOUND", "That event no longer exists.");
        const { event, facts } = loaded;

        const decision = decideEventDeletion(
          { globalRole: input.actor.globalRole, eventRole: await actorEventRole(tx, input.actor, input.eventId) },
          facts,
        );
        if (!decision.allowed) throw new EventDeletionError("EVENT_DELETE_FORBIDDEN", decision.reason);
        if (!eventNameConfirmed(event.name, input.confirmName)) {
          throw new EventDeletionError("EVENT_NAME_MISMATCH", "Type the event's exact name to confirm the deletion.");
        }

        // Lets the two append-only ledger tables accept this transaction's deletes (see the migration).
        await tx.$executeRaw`SELECT set_config('imsda.event_deletion', 'on', true)`;

        const storageKeys = [
          ...(await tx.eventAsset.findMany({ where: { eventId: input.eventId }, select: { storageKey: true } })),
          // Files staff attached to messages (#824) are stored the same way and go with the event.
          ...(await tx.messageFile.findMany({ where: { eventId: input.eventId }, select: { storageKey: true } })),
          // Files uploaded to form fields (#151) go with the event too; their rows cascade with it.
          ...(await tx.formUpload.findMany({ where: { eventId: input.eventId }, select: { storageKey: true } })),
          // Attendee event photos (#314): full and thumbnail files; their rows cascade with the event.
          ...(await tx.eventPhoto.findMany({ where: { eventId: input.eventId }, select: { storageKey: true, thumbStorageKey: true } }))
            .flatMap((photo) => [photo.storageKey, photo.thumbStorageKey].map((storageKey) => ({ storageKey }))),
        ].flatMap((asset) => (asset.storageKey ? [asset.storageKey] : []));
        await removeEventOwnedRows(tx, input.eventId);

        // The event's own audit history is kept (its eventId becomes null when
        // the event goes). This row records the deletion itself, with counts
        // and dates only.
        const metadata: EventDeletionAuditMetadata = {
          eventId: event.id,
          name: event.name,
          startsAt: event.startsAt.toISOString(),
          endsAt: event.endsAt.toISOString(),
          wasPublished: facts.isPublished,
          counts: facts.counts,
        };
        await tx.auditLog.create({
          data: {
            actorUserId: input.actor.userId,
            action: "EVENT_DELETED",
            entityType: "Event",
            entityId: event.id,
            correlationId: currentCorrelationId() ?? crypto.randomUUID(),
            summary: `Deleted event: ${event.name}.`,
            metadata: metadata as unknown as Prisma.InputJsonValue,
          },
        });
        return { eventId: event.id, name: event.name, counts: facts.counts, storageKeys };
      },
      { timeout: EVENT_DELETION_TRANSACTION_TIMEOUT_MS, maxWait: EVENT_DELETION_TRANSACTION_MAX_WAIT_MS },
    );
    // Uploaded files go only after the rows are committed away. A file that
    // cannot be removed is logged, never a reason to report the deletion failed.
    if (result.storageKeys.length > 0) {
      const { deleteAsset } = await import("@/modules/events/asset-storage");
      for (const key of result.storageKeys) {
        try { await deleteAsset(key); } catch (error) { logError("Deleted event's uploaded file could not be removed", error); }
      }
    }
    return { eventId: result.eventId, name: result.name, counts: result.counts };
  } catch (error) {
    if (isTransactionDeadlineExceeded(error)) {
      throw new EventDeletionError("EVENT_DELETE_TIMEOUT", "Deleting this event took too long and nothing was removed. Contact support.");
    }
    if (isLockTimeoutError(error) || isDeadlockError(error) || isTransactionStartTimeout(error)) {
      throw new EventDeletionError("EVENT_BUSY", "The event is busy with other changes. Try again in a moment.");
    }
    throw error;
  }
}

/**
 * Removes the event's rows, leaves shared records alone, and deletes the event last. Exported so the real-database
 * check can run it on an event that holds the rows a deletable event never has (announcements, sent messages and
 * their file links), which the decision to delete otherwise keeps out of reach.
 */
export async function removeEventOwnedRows(tx: Db, eventId: string) {
  const inEvent = { eventId };

  // 1. Outbound email: cancel what has not gone out, then remove the rows.
  //    Message rows must go before template versions (RESTRICT).
  await tx.messageOutbox.updateMany({
    where: { eventId, status: { in: ["PENDING", "PROCESSING"] } },
    data: { status: "CANCELLED" },
  });
  // Provider events (delivery webhooks, which carry the recipient's address in
  // their payload) go with their messages. They are matched by the outbox rows'
  // provider ids as well as the link, in one statement with a subquery so a large
  // event cannot hit bind-parameter limits. Best effort against concurrency: a
  // webhook committing between this statement and the transaction's end is not
  // seen, and is stored without a message (with the recipient stripped).
  await tx.$executeRaw`
    DELETE FROM "MessageProviderEvent"
    WHERE "messageOutboxId" IN (SELECT "id" FROM "MessageOutbox" WHERE "eventId" = ${eventId})
       OR ("provider" = 'RESEND' AND "providerMessageId" IN (
            SELECT "providerMessageId" FROM "MessageOutbox" WHERE "eventId" = ${eventId} AND "providerMessageId" IS NOT NULL))`;
  await tx.messageOutbox.deleteMany({ where: inEvent });

  // 2. Payment processor bookkeeping, then payments themselves.
  await tx.squareWebhookEvent.deleteMany({ where: inEvent });
  await tx.refund.deleteMany({ where: inEvent });
  await tx.paymentAttempt.deleteMany({ where: inEvent });
  await tx.payment.deleteMany({ where: inEvent });

  // 2b. Meals (#210): the ledger RESTRICTs the adjustment lines it posted and the selections RESTRICT services and
  //     plans, so they go first, newest layer first. Their append-only triggers accept this transaction's deletes.
  await tx.eventMealLedgerEntry.deleteMany({ where: inEvent });
  await tx.eventMealSelectionChange.deleteMany({ where: inEvent });
  // Café scanner results (#1028) point at tickets and their import batches; their append-only triggers accept this transaction's deletes.
  await tx.eventMealRedemption.deleteMany({ where: inEvent });
  await tx.eventMealImportBatch.deleteMany({ where: inEvent });
  await tx.eventMealTicket.deleteMany({ where: inEvent });
  await tx.eventMealSelection.deleteMany({ where: inEvent });
  await tx.eventMealServiceChange.deleteMany({ where: inEvent });

  // 2c. Issued-asset money (#214): the ledger points at the registration adjustment lines it posted, at issuances and
  //     at registrations, and a deposit's coverage points at both, so they go before all of those. Their append-only
  //     triggers accept this transaction's deletes.
  await tx.assetDepositCover.deleteMany({ where: inEvent });
  await tx.assetLedgerEntry.deleteMany({ where: inEvent });

  // 3. Promo redemptions and adjustments (redemptions RESTRICT the promo code).
  await tx.promoCodeRedemption.deleteMany({ where: inEvent });
  await tx.registrationAdjustment.deleteMany({ where: inEvent });
  await tx.promoCode.deleteMany({ where: inEvent });

  // 4. Merchandise: orders first (lines point at products), then products
  //    (which RESTRICT the artwork asset) and the catalog.
  await tx.merchandiseOrderLine.deleteMany({ where: inEvent });
  await tx.merchandiseOrderStatusChange.deleteMany({ where: inEvent });
  await tx.merchandiseOrder.deleteMany({ where: inEvent });
  // Day passes (#1706): an event with any order is refused above and the foreign keys refuse it again; this removes only what a deletable event can hold.
  await tx.dayPassOrderLine.deleteMany({ where: inEvent });
  await tx.dayPassOrder.deleteMany({ where: inEvent });
  await tx.dayPassType.deleteMany({ where: inEvent });
  await tx.dayPassSettings.deleteMany({ where: inEvent });
  await tx.merchandiseProduct.deleteMany({ where: inEvent });
  await tx.merchandiseCatalog.deleteMany({ where: inEvent });

  // 5. Honors: enrollments (RESTRICT their offering), offerings (RESTRICT
  //    session and location), sessions, rooms (#834).
  await tx.honorEnrollment.deleteMany({ where: inEvent });
  await tx.honorOffering.deleteMany({ where: inEvent });
  await tx.honorSession.deleteMany({ where: inEvent });
  await tx.honorRoom.deleteMany({ where: inEvent });

  // 6. Append-only registration ledgers (RESTRICT registration and attendee).
  await tx.registrationOperation.deleteMany({ where: inEvent });
  await tx.registrationPaymentChoiceOperation.deleteMany({ where: inEvent });
  // Cancellation policy versions and the calculations that cite them (#169): append-only, so they are removed here,
  // calculations first (they RESTRICT their version), under the same transaction-local setting as the ledgers above.
  // The requests that cite a calculation (#170) go first: their timeline, then the requests.
  // What was carried out for a request (#171) goes before the request it RESTRICTs: its refund legs, then the execution.
  await tx.cancellationExecutionRefund.deleteMany({ where: inEvent });
  await tx.cancellationExecution.deleteMany({ where: inEvent });
  await tx.cancellationRequestEvent.deleteMany({ where: inEvent });
  await tx.cancellationRequest.deleteMany({ where: inEvent });
  await tx.cancellationCalculation.deleteMany({ where: inEvent });
  await tx.eventCancellationPolicyVersion.deleteMany({ where: inEvent });

  // 7. Forms: capacity reservations, submissions and staff-started registrations (#1510) RESTRICT form versions. Only
  //    discarded and sent staff drafts are left by now (an open or sent-to-registrant one blocks the deletion), and they hold no answers.
  await tx.staffRegistrationDraft.deleteMany({ where: inEvent });
  await tx.registrationCapacityReservation.deleteMany({ where: inEvent });
  await tx.publicRegistrationSubmission.deleteMany({ where: inEvent });
  await tx.formTestSubmission.deleteMany({ where: inEvent });

  // 8. Tags and notes on registrations and attendees (assignments RESTRICT tags).
  await tx.attendeeTagAssignment.deleteMany({ where: inEvent });
  await tx.registrationTagAssignment.deleteMany({ where: inEvent });
  await tx.staffNote.deleteMany({ where: inEvent });

  // 9. Shared roster rows may remember which registration created them; the
  //    roster member stays, the pointer to a deleted registration does not.
  await tx.$executeRaw`
    UPDATE "ClubRosterMember" SET "sourceRegistrationId" = NULL
    WHERE "sourceRegistrationId" IN (SELECT "id" FROM "Registration" WHERE "eventId" = ${eventId})`;
  await tx.$executeRaw`
    UPDATE "ImportRecord" SET "matchedRegistrationId" = NULL
    WHERE "matchedRegistrationId" IN (SELECT "id" FROM "Registration" WHERE "eventId" = ${eventId})`;

  // 9b. Lodging assignments, the lodging waitlist and room notices (#200) point at registrations and attendees with
  //     NO ACTION keys, so they go first. Their delete triggers accept this transaction's deletes (see
  //     `imsda.event_deletion` above) and refuse every other delete.
  // Issued assets (#213) point at attendees, registrations and lodging assignments, so they go before all of those.
  // Slice 2 (#214): facility issues point at units, holds and assets, so they go before those.
  await tx.facilityIssueHistory.deleteMany({ where: inEvent });
  await tx.facilityIssue.deleteMany({ where: inEvent });
  await tx.assetIssuanceHistory.deleteMany({ where: inEvent });
  await tx.assetIssuance.deleteMany({ where: inEvent });
  await tx.issuedAsset.deleteMany({ where: inEvent });
  await tx.issuedAssetType.deleteMany({ where: inEvent });
  await tx.eventLodgingAssignmentNotice.deleteMany({ where: inEvent });
  await tx.eventLodgingWaitlistHistory.deleteMany({ where: inEvent });
  await tx.eventLodgingWaitlistEntry.deleteMany({ where: inEvent });
  await tx.eventLodgingAssignmentHistory.deleteMany({ where: inEvent });
  await tx.eventLodgingAssignment.deleteMany({ where: inEvent });
  await tx.eventLodgingPlaceholder.deleteMany({ where: inEvent });

  // 9c. Sealed health copies of this event (#924) point at the event and the person only. Their delete trigger accepts
  //     this transaction's deletes (`imsda.event_deletion`) and refuses every other delete. A copy under a legal hold
  //     blocks the deletion before this point (`eventDeletionBlockers`).
  await tx.healthRecordSnapshot.deleteMany({ where: inEvent });

  // 10. Registrations: cascades attendees, check-ins, waitlist, club
  //     registrations and assignments, access tokens, transfer moves.
  await tx.clubEventAssignment.deleteMany({ where: inEvent });
  // Teams registered through the general registration link (#931): waiting ones hold typed-in answers, so they go with the event.
  await tx.generalLinkSubmission.deleteMany({ where: inEvent });
  await tx.clubEventRegistration.deleteMany({ where: inEvent });
  await tx.clubRegistrationDraft.deleteMany({ where: inEvent });
  await tx.memberTransferRegistrationMove.deleteMany({ where: inEvent });
  await tx.registration.deleteMany({ where: inEvent });

  // 10b. Consent policies of this event (#129). Applicability rows RESTRICT the attendee types they name, so they go
  //      first, then the versions and the policies. A published version's delete trigger accepts this transaction's
  //      deletes (`imsda.event_deletion`) and refuses every other delete. Organization-scoped policies have no event
  //      and stay; only this event's applicability rows to them are removed.
  //      Acknowledgment evidence (#150) is deliberately NOT removed here. It is append-only, retention is a human decision,
  //      and `eventDeletionBlockers` already refused an event that holds any, so none exists by this point. Were one ever
  //      to slip through, its RESTRICT references (registration, policy version, event) make the registration delete in
  //      step 10 fail closed instead of erasing it.
  await tx.eventConsentPolicyApplicability.deleteMany({ where: inEvent });
  await tx.consentPolicyVersion.deleteMany({ where: { policy: { eventId } } });
  await tx.consentPolicy.deleteMany({ where: inEvent });

  // 10c. The shared visiting club sign-up link (#2292) is setup only and RESTRICTs the event. Requests and one-person
  //      links block the deletion before this point, so none refers to it.
  await tx.visitingClubSharedLink.deleteMany({ where: inEvent });

  // 11. Configuration that registrations pointed at.
  await tx.registrationForm.deleteMany({ where: inEvent });
  await tx.eventLocation.deleteMany({ where: inEvent });
  await tx.eventAttendeeType.deleteMany({ where: inEvent });
  await tx.eventAttendeeClassification.deleteMany({ where: inEvent });
  await tx.eventTag.deleteMany({ where: inEvent });
  await tx.eventMessageTemplate.deleteMany({ where: inEvent });
  // Message files (#824): the foreign keys to them are RESTRICT, so they go only once nothing refers to them: the
  // outbox rows are gone (step 1), the announcements and the template versions with their file links just now.
  await tx.announcement.deleteMany({ where: inEvent });
  await tx.messageFile.deleteMany({ where: inEvent });

  // 12. Content and files: links RESTRICT assets, and the event RESTRICTs its badge artwork.
  await tx.event.update({ where: { id: eventId }, data: { badgeBackgroundAssetId: null } });
  await tx.eventContentLink.deleteMany({ where: { section: { eventId } } });
  await tx.eventContentSection.deleteMany({ where: inEvent });
  await tx.eventAsset.deleteMany({ where: inEvent });

  // 13. The event: cascades everything still hanging off it (staff access,
  //     settings, community, imports, announcements, awards, and the rest).
  //     Audit history keeps its rows with the event reference cleared.
  await tx.event.delete({ where: { id: eventId } });
}

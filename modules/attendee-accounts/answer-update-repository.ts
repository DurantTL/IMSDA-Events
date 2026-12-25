import "server-only";

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  AttendeeAnswerUpdateError,
  editableAttendeeFields,
  isSeminarPreferenceField,
  prepareTieredAttendeeAnswerUpdate,
} from "@/modules/attendee-accounts/registration-answer-policy";
import { syncAttendeeChoiceSelections } from "@/modules/registrations/amendments-repository";
import { storedRegistrationResponses } from "@/modules/registrations/stored-responses";
import { isNotAttendingAnswer } from "@/modules/forms/definition";
import { enqueueRegistrationUpdatedMessage } from "@/modules/communications/transactional-messages";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { ClubTeamError } from "@/modules/club-teams/errors";
import { enforceTeamRegistrationRules } from "@/modules/club-teams/registration-guard";
import { registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { hydrateFormOptions } from "@/modules/forms/form-options-repository";
import { publicAttendeeName } from "@/modules/public-access/domain";

function recordFromJson(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function valuesEqual(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function updateTieredRegistrationAnswersWithClient(
  tx: Prisma.TransactionClient,
  input: {
    registrationId: string;
    clientRequestId: string;
    expectedUpdatedAt: string;
    attendees: Array<{
      attendeeId: string;
      responses: Record<string, unknown>;
    }>;
    now: Date;
    /** The "Team approval requested" switch (#1016), read by the caller before its transaction opens. */
    notifyApprovers: boolean;
    audit: {
      action: string;
      summary: (confirmationCode: string) => string;
      metadata: Record<string, string | number | boolean | null>;
    };
  },
) {
  await tx.$queryRaw(Prisma.sql`
    SELECT "id"
    FROM "Registration"
    WHERE "id" = ${input.registrationId}
      AND "status" IN ('SUBMITTED', 'CONFIRMED', 'WAITLISTED')
    FOR UPDATE
  `);
  const registration = await tx.registration.findFirst({
    where: {
      id: input.registrationId,
      status: { in: ["SUBMITTED", "CONFIRMED", "WAITLISTED"] },
    },
    select: {
      id: true,
      status: true,
      eventId: true,
      confirmationCode: true,
      updatedAt: true,
      event: {
        select: {
          attendeeEditPolicy: true,
          timezone: true,
          seminarPreferenceClosesOn: true,
          seminarPreferenceSelfServiceLocked: true,
        },
      },
      operations: {
        where: { type: "AMENDMENT" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { afterSnapshot: true },
      },
      publicFormSubmission: {
        select: {
          responses: true,
          formVersionId: true,
          formVersion: { select: { definition: true, formId: true } },
        },
      },
      attendees: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          formResponses: true,
          profileSnapshot: true,
          person: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });
  if (!registration) return null;
  const requestFingerprint = createHash("sha256").update(JSON.stringify({
    expectedUpdatedAt: input.expectedUpdatedAt,
    attendees: input.attendees,
  })).digest("hex");
  const priorRequest = await tx.auditLog.findFirst({
    where: {
      eventId: registration.eventId,
      entityId: registration.id,
      action: input.audit.action,
      correlationId: input.clientRequestId,
    },
    select: { metadata: true },
  });
  if (priorRequest) {
    const metadata = recordFromJson(priorRequest.metadata);
    if (metadata.requestFingerprint !== requestFingerprint) {
      throw new AttendeeAnswerUpdateError(
        "IDEMPOTENCY_KEY_REUSED",
        "That update request ID was already used for different choices. Refresh and try again.",
      );
    }
    // Phone, email and date values are never kept in the audit record (#1198): they come back from the current rows.
    const redactedKeys = Array.isArray(metadata.redactedTypedKeys) ? metadata.redactedTypedKeys.map(String) : [];
    const storedResponse = metadata.response as {
      expectedUpdatedAt: string;
      attendees: Array<{
        attendeeId: string;
        name: string;
        responses: Record<string, unknown>;
        lockedFieldKeys: string[];
      }>;
    };
    const replayed = {
      ...storedResponse,
      attendees: storedResponse.attendees.map((replayAttendee) => {
        const current = recordFromJson(registration.attendees.find((row) => row.id === replayAttendee.attendeeId)?.formResponses);
        const responses = { ...replayAttendee.responses };
        for (const key of redactedKeys) {
          if (Object.hasOwn(current, key)) responses[key] = current[key];
          else delete responses[key];
        }
        return { ...replayAttendee, responses };
      }),
    };
    return {
      ...(replayed as {
        expectedUpdatedAt: string;
        attendees: Array<{
          attendeeId: string;
          name: string;
          responses: Record<string, unknown>;
          lockedFieldKeys: string[];
        }>;
      }),
      pendingMessageIds: [] as string[],
      registrationId: registration.id,
    };
  }
  if (!registration.publicFormSubmission) {
    throw new AttendeeAnswerUpdateError(
      "NO_EDITABLE_ANSWERS",
      "This registration is not connected to a published form, so the event team must update its attendee choices.",
    );
  }
  if (registration.updatedAt.toISOString() !== input.expectedUpdatedAt) {
    throw new AttendeeAnswerUpdateError(
      "INVALID_ANSWER",
      "This registration changed after you opened it. Refresh and review the latest answers.",
    );
  }

  const submission = registration.publicFormSubmission;
  const registrationResponses = storedRegistrationResponses(registration);
  // Stored definitions hold no directory choices (#482); hydrate them (via
  // this transaction) before the answers are checked against the form.
  const definition = await hydrateFormOptions(
    registrationFormDefinitionSchema.parse(submission.formVersion.definition),
    { client: tx, retainedResponses: registrationResponses },
  );
  const editable = editableAttendeeFields(
    definition,
    registration.event.attendeeEditPolicy,
  );
  const editableKeys = new Set(editable.map((field) => field.key));
  const typedAnswerKeys = editable
    .filter((field) => field.type === "PHONE" || field.type === "EMAIL" || field.type === "DATE")
    .map((field) => field.key);
  const seminarFields = definition.sections
    .flatMap((section) => section.fields)
    .filter(isSeminarPreferenceField);
  const seminarKeys = new Set(seminarFields.map((field) => field.key));
  const lockedAssignments = seminarKeys.size > 0
    ? await tx.programAttendeeAssignment.findMany({
        where: {
          attendeeIdSnapshot: { in: registration.attendees.map((attendee) => attendee.id) },
          outcome: "ASSIGNED",
          optionValue: { not: null },
          run: {
            eventId: registration.eventId,
            // Runs cover every version of the form (WR26).
            formId: submission.formVersion.formId,
            fieldKeySnapshot: { in: [...seminarKeys] },
            invalidatedAt: null,
            supersededBy: { none: {} },
          },
        },
        select: {
          attendeeIdSnapshot: true,
          run: { select: { fieldKeySnapshot: true } },
        },
      })
    : [];
  const assignmentLocks = new Map<string, Set<string>>();
  for (const assignment of lockedAssignments) {
    const locked = assignmentLocks.get(assignment.attendeeIdSnapshot) ?? new Set<string>();
    locked.add(assignment.run.fieldKeySnapshot);
    assignmentLocks.set(assignment.attendeeIdSnapshot, locked);
  }
  const lockedFieldKeys = (attendeeId: string) => editable
    .filter((field) => assignmentLocks.get(attendeeId)?.has(field.key))
    .map((field) => field.key);
  const currentById = new Map(
    registration.attendees.map((attendee) => [attendee.id, attendee]),
  );
  const seen = new Set<string>();
  const prepared = input.attendees.map((attendeeInput) => {
    if (seen.has(attendeeInput.attendeeId)) {
      throw new AttendeeAnswerUpdateError(
        "INVALID_ANSWER",
        "Each attendee can be updated only once per request.",
      );
    }
    seen.add(attendeeInput.attendeeId);
    const attendee = currentById.get(attendeeInput.attendeeId);
    if (!attendee) {
      throw new AttendeeAnswerUpdateError(
        "INVALID_ANSWER",
        "One of the attendees changed after you opened the registration.",
      );
    }
    const currentResponses = recordFromJson(attendee.formResponses);
    const preparedUpdate = prepareTieredAttendeeAnswerUpdate({
      definition,
      policy: registration.event.attendeeEditPolicy,
      registrationResponses,
      currentResponses,
      changes: attendeeInput.responses,
    });
    return {
      attendee,
      ...preparedUpdate,
      changedKeys: [...editableKeys].filter((key) => (
        !valuesEqual(currentResponses[key], preparedUpdate.responses[key])
      )),
    };
  });

  const changedFields = [...new Set(
    prepared.flatMap((update) => update.changedKeys),
  )].sort();
  const changedSeminarFields = changedFields.filter((key) => seminarKeys.has(key));
  if (changedFields.length > 0) {
    if (changedSeminarFields.length > 0) {
      const today = calendarDateInEventTimeZone(input.now, registration.event.timezone);
      if (
        registration.event.seminarPreferenceSelfServiceLocked
        || (
          registration.event.seminarPreferenceClosesOn
          && today > registration.event.seminarPreferenceClosesOn
        )
      ) {
        throw new AttendeeAnswerUpdateError(
          "SEMINAR_PREFERENCES_LOCKED",
          "Seminar preference self-service is closed. Contact the event team for help.",
        );
      }
      if (lockedAssignments.some((assignment) => prepared.some((update) => (
        update.attendee.id === assignment.attendeeIdSnapshot
        && update.changedKeys.includes(assignment.run.fieldKeySnapshot)
      )))) {
        throw new AttendeeAnswerUpdateError(
          "FINAL_ASSIGNMENT_LOCKED",
          "A final seminar assignment is recorded. Contact the event team for help.",
        );
      }
    }
    for (const update of prepared) {
      if (update.changedKeys.length === 0) continue;
      await tx.registrationAttendee.update({
        where: { id: update.attendee.id },
        data: { formResponses: update.responses as Prisma.InputJsonValue },
      });
    }
    // Choice rows follow the saved answers for just the people and fields that changed (#893), in this transaction.
    await syncAttendeeChoiceSelections(tx, {
      eventId: registration.eventId,
      formId: submission.formVersion.formId,
      formVersionId: submission.formVersionId,
      registrationId: registration.id,
      definition,
      registrationResponses,
      attendees: prepared
        .filter((update) => update.changedKeys.length > 0)
        .map((update) => ({ attendeeId: update.attendee.id, responses: update.responses })),
      fieldKeys: changedFields,
      now: input.now,
      writeSelections: registration.status !== "WAITLISTED",
    });
    // A team registration keeps its event's team rules whoever edits it (#809); nothing is saved if they break.
    let teamMessageIds: string[] = [];
    try {
      // Only someone whose own answers change here can be stopped by their own declined permission; a teammate's never stops this.
      teamMessageIds = (await enforceTeamRegistrationRules(tx, registration.id, {
        declineScope: "CHANGED_ONLY",
        notifyApprovers: input.notifyApprovers,
        changedAttendeeIds: new Set(prepared.filter((update) => update.changedKeys.length > 0).map((update) => update.attendee.id)),
      })).queuedMessageIds;
    } catch (error) {
      if (error instanceof ClubTeamError) throw new AttendeeAnswerUpdateError("INVALID_ANSWER", error.message);
      throw error;
    }
    await tx.registration.update({
      where: { id: registration.id },
      data: { updatedAt: input.now },
    });
    const invalidated = await tx.programAssignmentRun.updateMany({
      where: {
        eventId: registration.eventId,
        formId: submission.formVersion.formId,
        fieldKeySnapshot: { in: changedFields },
        invalidatedAt: null,
        assignments: {
          none: {
            attendeeIdSnapshot: { in: registration.attendees.map((attendee) => attendee.id) },
            outcome: "ASSIGNED",
            optionValue: { not: null },
          },
        },
      },
      data: { invalidatedAt: input.now },
    });
    const result = {
      expectedUpdatedAt: input.now.toISOString(),
      attendees: prepared.map((update) => ({
        attendeeId: update.attendee.id,
        name: publicAttendeeName(
          update.attendee.profileSnapshot,
          update.attendee.person,
        ),
        responses: Object.fromEntries(
          Object.entries(update.responses).filter(([key]) => editableKeys.has(key)),
        ),
        lockedFieldKeys: lockedFieldKeys(update.attendee.id),
      })),
    };
    const queued = changedSeminarFields.length > 0
      ? await enqueueRegistrationUpdatedMessage(tx, {
          eventId: registration.eventId,
          registrationId: registration.id,
          correlationId: input.clientRequestId,
          transitionKey: `seminar-preferences:${input.clientRequestId}`,
          changeCategory: "SEMINAR_PREFERENCES",
          seminarPreferences: prepared.map((update) => ({
            attendeeName: publicAttendeeName(
              update.attendee.profileSnapshot,
              update.attendee.person,
            ),
            fields: seminarFields.map((field) => {
              const value = update.responses[field.key];
              return {
                label: field.label,
                notAttending: isNotAttendingAnswer(value),
                choices: Array.isArray(value)
                  ? value.flatMap((label) => (
                      typeof label === "string" && field.options.includes(label)
                        ? [field.optionLabels?.[label] ?? label]
                        : []
                    ))
                  : [],
              };
            }),
          })),
        })
      : { pendingMessageIds: [] as string[] };
    await tx.auditLog.create({
      data: {
        eventId: registration.eventId,
        action: input.audit.action,
        entityType: "Registration",
        entityId: registration.id,
        correlationId: input.clientRequestId,
        summary: input.audit.summary(registration.confirmationCode),
        metadata: {
          ...input.audit.metadata,
          policy: registration.event.attendeeEditPolicy,
          attendeeCount: prepared.length,
          changedFields,
          changedAt: input.now.toISOString(),
          requestFingerprint,
          previousSeminarPreferences: prepared
            .filter((update) => update.changedKeys.some((key) => seminarKeys.has(key)))
            .map((update) => ({
              attendeeId: update.attendee.id,
              responses: Object.fromEntries(update.changedKeys
                .filter((key) => seminarKeys.has(key))
                .map((key) => [
                  key,
                  recordFromJson(update.attendee.formResponses)[key] ?? null,
                ])),
            })),
          newSeminarPreferences: prepared
            .filter((update) => update.changedKeys.some((key) => seminarKeys.has(key)))
            .map((update) => ({
              attendeeId: update.attendee.id,
              responses: Object.fromEntries(update.changedKeys
                .filter((key) => seminarKeys.has(key))
                .map((key) => [
                  key,
                  update.responses[key] ?? null,
                ])),
            })),
          invalidatedAssignmentRunCount: invalidated.count,
          // PHONE, EMAIL and DATE values stay out of the audit record (#1198); replay rebuilds them from the current rows.
          redactedTypedKeys: typedAnswerKeys,
          response: {
            ...result,
            attendees: result.attendees.map((resultAttendee, index) => ({
              ...resultAttendee,
              responses: Object.fromEntries(Object.entries(resultAttendee.responses).map(([key, value]) => [
                key,
                typedAnswerKeys.includes(key) ? (prepared[index]?.changedKeys.includes(key) ? "(changed)" : "(unchanged)") : value,
              ])),
            })),
          },
        } as unknown as Prisma.InputJsonObject,
      },
    });
    return { ...result, pendingMessageIds: [...queued.pendingMessageIds, ...teamMessageIds], registrationId: registration.id };
  }

  return {
    expectedUpdatedAt: changedFields.length > 0
      ? input.now.toISOString()
      : registration.updatedAt.toISOString(),
    attendees: prepared.map((update) => ({
      attendeeId: update.attendee.id,
      name: publicAttendeeName(
        update.attendee.profileSnapshot,
        update.attendee.person,
      ),
      responses: Object.fromEntries(
        Object.entries(update.responses).filter(([key]) => editableKeys.has(key)),
      ),
      lockedFieldKeys: lockedFieldKeys(update.attendee.id),
    })),
    pendingMessageIds: [] as string[],
    registrationId: registration.id,
  };
}

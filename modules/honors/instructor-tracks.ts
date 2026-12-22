import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { storedRegistrationResponses } from "@/modules/registrations/amendments-repository";
import {
  TRAINING_TRACK_FIELD_KEY,
  clubFromAnswers,
  mergeTrackChoices,
  sortTrackRoster,
  type TrackChoice,
  type TrackRosterRow,
} from "@/modules/honors/instructor-track-domain";

/**
 * Reading training tracks for instructors: the choices an event's published registration form offers, and the people
 * who picked one. See docs/HONORS-INSTRUCTORS.md, "Training tracks".
 */

type ReadClient = Pick<Prisma.TransactionClient, "registrationFormVersion">;

/** The tracks staff may assign: choices of the published form's `training_track` question, without "N/A". */
export async function listEventTrackChoices(eventId: string, client: ReadClient = getPrisma()): Promise<TrackChoice[]> {
  const versions = await client.registrationFormVersion.findMany({
    where: { status: "PUBLISHED", form: { eventId, status: "PUBLISHED" } },
    orderBy: [{ formId: "asc" }, { versionNumber: "asc" }],
    select: { definition: true },
  });
  return mergeTrackChoices(versions.map((version) => version.definition));
}

/**
 * Whether the Instructors page has tracks to deal with: the published form offers some, or somebody is still assigned
 * one (the form may since be archived or unpublished, and staff must still be able to see and remove that teacher).
 */
export async function eventHasTrainingTracks(eventId: string): Promise<boolean> {
  if (await getPrisma().honorInstructorTrack.count({ where: { instructor: { eventId, revokedAt: null } } }) > 0) return true;
  return (await listEventTrackChoices(eventId)).length > 0;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/**
 * Everyone in an active (submitted or confirmed) registration of the event whose own track answer is `choice`: name
 * and club only. The answers are read here to find the track and the club and are never returned.
 */
export async function loadTrackRoster(eventId: string, choice: string): Promise<TrackRosterRow[]> {
  const registrations = await getPrisma().registration.findMany({
    where: { eventId, status: { in: ["SUBMITTED", "CONFIRMED"] } },
    select: {
      operations: { where: { type: "AMENDMENT" }, orderBy: { createdAt: "desc" }, take: 1, select: { afterSnapshot: true } },
      publicFormSubmission: { select: { responses: true, attendeeResponses: true, formVersion: { select: { definition: true } } } },
      attendees: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { countsForEvent: true, formResponses: true, person: { select: { firstName: true, lastName: true } } },
      },
    },
  });
  const rows: Array<Omit<TrackRosterRow, "key">> = [];
  for (const registration of registrations) {
    const submitted = registration.publicFormSubmission?.attendeeResponses;
    registration.attendees.forEach((attendee, index) => {
      // The same fallback the staff attendee list uses: the attendee's own answers, else the original submission's.
      const own = record(attendee.formResponses);
      const answers = Object.keys(own).length > 0 ? own : record(Array.isArray(submitted) ? submitted[index] : undefined);
      if (!attendee.countsForEvent || answers[TRAINING_TRACK_FIELD_KEY] !== choice) return;
      rows.push({
        firstName: attendee.person.firstName,
        lastName: attendee.person.lastName,
        clubName: clubFromAnswers(registration.publicFormSubmission?.formVersion.definition, storedRegistrationResponses(registration), answers),
      });
    });
  }
  return sortTrackRoster(rows);
}

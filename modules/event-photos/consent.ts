import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { publicAttendeeName } from "@/modules/public-access/domain";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { accountIsKnownMinor, attendeeChildStatus } from "@/modules/event-photos/age";
import { eventPhotosEnabled, photoHelpEmail } from "@/modules/event-photos/access";
import { eventPhotoNotFound, EventPhotoRequestError } from "@/modules/event-photos/errors";
import { CHILD_PHOTO_PERMISSION_VERSION } from "@/modules/event-photos/wording";

/**
 * The parent question (#314): "may photos with my child be shown". Asked only on an individual registration, whose
 * contact is the family: a club, group or general-link registration is filled in by a director or contact person, who is
 * not each child's parent, so nothing is asked there and those children stay a No. Never taken from another form.
 */

export function lockEventPhotos(tx: Prisma.TransactionClient, eventId: string) {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`event-photos:${eventId}`}, 0))`;
}

const activeStatuses = ["SUBMITTED", "CONFIRMED", "WAITLISTED"] as const;

const attendeeSelect = {
  id: true,
  personId: true,
  profileSnapshot: true,
  formResponses: true,
  attendeeTypeDefinition: { select: { minimumAge: true, maximumAge: true } },
  person: { select: { firstName: true, lastName: true, anonymizedAt: true } },
} satisfies Prisma.RegistrationAttendeeSelect;

async function familyRegistrations(where: Prisma.RegistrationWhereInput) {
  return getPrisma().registration.findMany({
    where: {
      ...where,
      status: { in: [...activeStatuses] },
      clubRegistration: { is: null },
      groupRegistration: { is: null },
      generalLinkSubmission: { is: null },
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      event: { select: { id: true, startsAt: true, timezone: true, helpEmail: true, attendeeEditPolicy: true } },
      attendees: { orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: attendeeSelect },
    },
  });
}

export type PhotoPermissionChild = {
  attendeeId: string;
  name: string;
  /** null while nobody has answered, which counts as No. */
  answer: boolean | null;
};

export type PhotoPermissionView = { enabled: boolean; helpEmail: string; wordingVersion: number; children: PhotoPermissionChild[] };

const hiddenView: PhotoPermissionView = { enabled: false, helpEmail: "", wordingVersion: CHILD_PHOTO_PERMISSION_VERSION, children: [] };

async function latestAnswers(client: Prisma.TransactionClient, attendeeIds: string[]) {
  if (attendeeIds.length === 0) return new Map<string, { personId: string; granted: boolean }>();
  const rows = await client.eventPhotoConsent.findMany({
    where: { attendeeId: { in: attendeeIds } },
    orderBy: [{ answeredAt: "desc" }, { id: "desc" }],
    distinct: ["attendeeId"],
    select: { attendeeId: true, personId: true, granted: true },
  });
  return new Map(rows.map((row) => [row.attendeeId, row]));
}

type FamilyRegistration = Awaited<ReturnType<typeof familyRegistrations>>[number];

async function childrenOf(registrations: FamilyRegistration[]) {
  const attendees = registrations.flatMap((registration) => {
    const startDate = calendarDateInEventTimeZone(registration.event.startsAt, registration.event.timezone);
    return registration.attendees
      .filter((attendee) => !attendee.person.anonymizedAt && attendeeChildStatus(attendee, startDate) !== "ADULT")
      .map((attendee) => ({ ...attendee, registrationId: registration.id }));
  });
  const answers = await latestAnswers(getPrisma(), attendees.map((attendee) => attendee.id));
  return attendees.map((attendee) => {
    const latest = answers.get(attendee.id);
    return {
      attendeeId: attendee.id,
      personId: attendee.personId,
      registrationId: attendee.registrationId,
      name: publicAttendeeName(attendee.profileSnapshot, attendee.person),
      // An answer given for someone else in this seat (a substitution) is no answer for this child.
      answer: latest && latest.personId === attendee.personId ? latest.granted : null,
    };
  });
}

/** The question for these registrations, which the caller has already authorized and which belong to one event. */
export async function getPhotoPermissionView(eventId: string, registrationIds: string[]): Promise<PhotoPermissionView> {
  if (registrationIds.length === 0 || !(await eventPhotosEnabled(eventId))) return hiddenView;
  const registrations = await familyRegistrations({ eventId, id: { in: registrationIds } });
  if (registrations.length === 0) return hiddenView;
  const children = await childrenOf(registrations);
  return {
    enabled: true,
    helpEmail: await photoHelpEmail(registrations[0]!.event.helpEmail),
    wordingVersion: CHILD_PHOTO_PERMISSION_VERSION,
    children: children.map(({ attendeeId, name, answer }) => ({ attendeeId, name, answer })),
  };
}

/**
 * Records changed answers as new history rows. A withdrawn yes hides, in the same transaction, approved photos that
 * show other people's children, and this family's own photos, until staff approve them again.
 */
export async function answerPhotoPermission(input: {
  eventId: string;
  registrationIds: string[];
  wordingVersion: number;
  answers: Record<string, boolean>;
  actor: { account: { id: string; verifiedEmail: string } } | { privateLink: true };
}) {
  if (input.registrationIds.length === 0 || !(await eventPhotosEnabled(input.eventId))) throw eventPhotoNotFound();
  if (input.wordingVersion !== CHILD_PHOTO_PERMISSION_VERSION) {
    throw new EventPhotoRequestError("WORDING_CHANGED", "The wording has changed. Reload the page and answer again.");
  }
  const registrations = await familyRegistrations({ eventId: input.eventId, id: { in: input.registrationIds } });
  const children = new Map((await childrenOf(registrations)).map((child) => [child.attendeeId, child]));
  if (Object.keys(input.answers).some((attendeeId) => !children.has(attendeeId))) throw eventPhotoNotFound();
  const accountId = "account" in input.actor ? input.actor.account.id : null;
  if ("account" in input.actor && Object.values(input.answers).includes(true) && (await accountIsKnownMinor(input.actor.account))) {
    throw new EventPhotoRequestError("UNDER_18", "Only an adult can give this permission. Ask a parent or guardian.");
  }

  await getPrisma().$transaction(async (tx) => {
    await lockEventPhotos(tx, input.eventId);
    const latest = await latestAnswers(tx, [...children.keys()]);
    const withdrawnRegistrationIds = new Set<string>();
    for (const [attendeeId, granted] of Object.entries(input.answers)) {
      const child = children.get(attendeeId)!;
      const previous = latest.get(attendeeId);
      const current = previous && previous.personId === child.personId ? previous.granted : null;
      if (current === granted) continue;
      // Where the event asks for sign-in before changes, a private link alone cannot turn a No back into a Yes.
      const editPolicy = registrations.find((registration) => registration.id === child.registrationId)!.event.attendeeEditPolicy;
      if (!accountId && granted && current === false && editPolicy === "VERIFY_EVERY_EDIT") {
        throw new EventPhotoRequestError("NOT_ALLOWED_NOW", "Sign in to your account to give this permission again.");
      }
      const row = await tx.eventPhotoConsent.create({
        data: {
          eventId: input.eventId,
          registrationId: child.registrationId,
          attendeeId,
          personId: child.personId,
          granted,
          wordingVersion: input.wordingVersion,
          answeredByAccountId: accountId,
          // The app's clock, so staff approval can compare it with when their permission list was read.
          answeredAt: new Date(),
        },
      });
      await writeAuditLog({
        eventId: input.eventId,
        action: "EVENT_PHOTO_CONSENT_CHANGED",
        entityType: "EventPhotoConsent",
        entityId: row.id,
        summary: `A photo permission answer was recorded: ${granted ? "yes" : "no"}.`,
        metadata: {
          registrationId: child.registrationId,
          attendeeId,
          granted,
          wordingVersion: input.wordingVersion,
          answeredByAccountId: accountId,
          source: accountId ? "ACCOUNT" : "PRIVATE_LINK",
        },
      }, tx);
      if (current === true && !granted) withdrawnRegistrationIds.add(child.registrationId);
    }
    if (withdrawnRegistrationIds.size === 0) return;
    const hidden = await tx.eventPhoto.updateMany({
      where: {
        eventId: input.eventId,
        status: "APPROVED",
        recheckRequiredAt: null,
        OR: [
          { childrenShown: "OTHERS" },
          { childrenShown: "OWN_ONLY", uploaderRegistrationIds: { hasSome: [...withdrawnRegistrationIds] } },
        ],
      },
      data: { recheckRequiredAt: new Date() },
    });
    if (hidden.count > 0) {
      await writeAuditLog({
        eventId: input.eventId,
        action: "EVENT_PHOTOS_HIDDEN_FOR_RECHECK",
        entityType: "Event",
        entityId: input.eventId,
        summary: `${hidden.count} event photo(s) hidden until staff check permission again.`,
        metadata: { count: hidden.count },
      }, tx);
    }
  });
}

/** The children whose parent currently says yes, for the staff member checking a photo. */
export async function permittedChildren(eventId: string) {
  const event = await getPrisma().event.findUnique({ where: { id: eventId }, select: { startsAt: true, timezone: true } });
  if (!event) return [];
  const granted = await getPrisma().eventPhotoConsent.findMany({
    where: { eventId },
    orderBy: [{ answeredAt: "desc" }, { id: "desc" }],
    distinct: ["attendeeId"],
    select: { attendeeId: true, personId: true, granted: true },
  });
  const yes = new Map(granted.filter((row) => row.granted).map((row) => [row.attendeeId, row.personId]));
  if (yes.size === 0) return [];
  const attendees = await getPrisma().registrationAttendee.findMany({
    where: { eventId, id: { in: [...yes.keys()] }, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } },
    select: attendeeSelect,
  });
  return attendees
    .filter((attendee) => yes.get(attendee.id) === attendee.personId && !attendee.person.anonymizedAt)
    .map((attendee) => ({ attendeeId: attendee.id, name: publicAttendeeName(attendee.profileSnapshot, attendee.person) }))
    .sort((left, right) => left.name.localeCompare(right.name));
}


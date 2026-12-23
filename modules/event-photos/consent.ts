import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { publicAttendeeName, publicContactFromSnapshot } from "@/modules/public-access/domain";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { accountIsKnownMinor, attendeeChildStatus, contactIsKnownMinor } from "@/modules/event-photos/age";
import { eventPhotosEnabled, photoHelpEmail } from "@/modules/event-photos/access";
import { eventPhotoNotFound, EventPhotoRequestError } from "@/modules/event-photos/errors";
import { isArchivedReadOnly } from "@/modules/events/archived-read-only";
import { lockEventPhotos } from "@/modules/event-photos/lock";
import { isHolderByOwnAddress } from "@/modules/event-photos/own-address";
import type { PhotoPermissionAnswer } from "@/modules/event-photos/domain";
import { CHILD_PHOTO_PERMISSION_VERSION } from "@/modules/event-photos/wording";

/**
 * The parent question (#314): "may photos with my child be shown". Asked only on an individual registration, whose
 * contact is the family: a club, group or general-link registration is filled in by a director or contact person, who is
 * not each child's parent, so nothing is asked there and those children stay a No. Never taken from another form.
 */

const activeStatuses = ["SUBMITTED", "CONFIRMED", "WAITLISTED"] as const;

type Account = { id: string; verifiedEmail: string };

const attendeeSelect = {
  id: true,
  personId: true,
  profileSnapshot: true,
  formResponses: true,
  attendeeTypeDefinition: { select: { minimumAge: true, maximumAge: true } },
  person: { select: { firstName: true, lastName: true, normalizedEmail: true, anonymizedAt: true } },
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
      accountHolderPersonId: true,
      contactSnapshot: true,
      accountHolderPerson: { select: { firstName: true, lastName: true, normalizedEmail: true } },
      event: {
        select: {
          id: true, startsAt: true, timezone: true, helpEmail: true, attendeeEditPolicy: true,
          archivedAt: true, isBillingContainer: true,
        },
      },
      attendees: { orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: attendeeSelect },
    },
  });
}

export type PhotoPermissionChild = {
  attendeeId: string;
  name: string;
  /** null while nobody has answered, which counts as No. */
  answer: boolean | null;
  /** The answer row the page was drawn from, so a stale page cannot write over a newer answer. */
  answerId: string | null;
};

export type PhotoPermissionView = {
  enabled: boolean;
  helpEmail: string;
  wordingVersion: number;
  /** The event is archived (#159): a Yes can be taken back, and nothing else can change. */
  withdrawOnly: boolean;
  children: PhotoPermissionChild[];
};

const hiddenView: PhotoPermissionView = {
  enabled: false, helpEmail: "", wordingVersion: CHILD_PHOTO_PERMISSION_VERSION, withdrawOnly: false, children: [],
};

async function latestAnswers(client: Prisma.TransactionClient, where: Prisma.EventPhotoConsentWhereInput) {
  const rows = await client.eventPhotoConsent.findMany({
    where,
    orderBy: [{ answeredAt: "desc" }, { id: "desc" }],
    distinct: ["attendeeId"],
    select: { id: true, attendeeId: true, registrationId: true, personId: true, granted: true },
  });
  return new Map(rows.map((row) => [row.attendeeId, row]));
}

type FamilyRegistration = Awaited<ReturnType<typeof familyRegistrations>>[number];

const normalized = (value: string) => value.trim().toLowerCase();

/** The registration's contact, with the same precedence as the private manage page. */
function contactOf(registration: FamilyRegistration) {
  const holder = registration.accountHolderPerson;
  return publicContactFromSnapshot(registration.contactSnapshot, {
    firstName: holder.firstName,
    lastName: holder.lastName,
    email: holder.normalizedEmail ?? "",
    phone: "",
  });
}

/**
 * The people a parent can be asked about. `mayAllow` is false when the registration's contact is a known minor or is
 * that attendee: nobody gives this permission for themselves. Someone with a recorded yes is always listed, so it can
 * be withdrawn.
 */
async function childrenOf(registrations: FamilyRegistration[]) {
  const perRegistration = await Promise.all(registrations.map(async (registration) => {
    const startDate = calendarDateInEventTimeZone(registration.event.startsAt, registration.event.timezone);
    const contact = contactOf(registration);
    const email = normalized(contact.email);
    const contactNames = [contact, registration.accountHolderPerson].map((name) => normalized(publicAttendeeName({}, name)));
    const isHolder = (attendee: FamilyRegistration["attendees"][number]) =>
      attendee.personId === registration.accountHolderPersonId
      || isHolderByOwnAddress(attendee, email, [contact, registration.accountHolderPerson]);
    const contactIsMinor =
      (await contactIsKnownMinor(email, registration.accountHolderPersonId))
      || registration.attendees.some((attendee) => isHolder(attendee) && attendeeChildStatus(attendee, startDate) === "CHILD");
    return registration.attendees
      .filter((attendee) => !attendee.person.anonymizedAt)
      .map((attendee) => {
        const name = publicAttendeeName(attendee.profileSnapshot, attendee.person);
        const isContact = isHolder(attendee)
          || contactNames.includes(normalized(name));
        const mayAllow = !contactIsMinor && !isContact && attendeeChildStatus(attendee, startDate) !== "ADULT";
        return { attendeeId: attendee.id, personId: attendee.personId, registrationId: registration.id, name, mayAllow };
      });
  }));
  const attendees = perRegistration.flat();
  const answers = await latestAnswers(getPrisma(), { attendeeId: { in: attendees.map((attendee) => attendee.attendeeId) } });
  return attendees
    .map((attendee) => {
      const latest = answers.get(attendee.attendeeId);
      // An answer given for someone else in this seat (a substitution) is no answer for this child.
      const own = latest && latest.personId === attendee.personId ? latest : null;
      return { ...attendee, answer: own?.granted ?? null, answerId: own?.id ?? null };
    })
    .filter((child) => child.mayAllow || child.answer === true);
}

/** Approved photos that may show a child whose permission just ended: hidden until staff check them again. */
async function hidePhotosAfterWithdrawal(tx: Prisma.TransactionClient, eventId: string, registrationIds: string[]) {
  const hidden = await tx.eventPhoto.updateMany({
    where: {
      eventId,
      status: "APPROVED",
      recheckRequiredAt: null,
      OR: [
        { childrenShown: "OTHERS" },
        { childrenShown: "OWN_ONLY", uploaderRegistrationIds: { hasSome: registrationIds } },
      ],
    },
    data: { recheckRequiredAt: new Date() },
  });
  if (hidden.count === 0) return;
  await writeAuditLog({
    eventId,
    action: "EVENT_PHOTOS_HIDDEN_FOR_RECHECK",
    entityType: "Event",
    entityId: eventId,
    summary: `${hidden.count} event photo(s) hidden until staff check permission again.`,
    metadata: { count: hidden.count },
  }, tx);
}

/** Yes answers whose registration is no longer active, whose seat now holds someone else (or nobody), or whose child was anonymized. */
function endedYesAnswers(client: Prisma.TransactionClient, eventId: string) {
  return client.$queryRaw<Array<{ registrationId: string; attendeeId: string; personId: string; wordingVersion: number }>>`
    SELECT latest."registrationId", latest."attendeeId", latest."personId", latest."wordingVersion"
    FROM (
      SELECT DISTINCT ON (consent."attendeeId") consent.*
      FROM "EventPhotoConsent" consent
      WHERE consent."eventId" = ${eventId}
      ORDER BY consent."attendeeId", consent."answeredAt" DESC, consent."id" DESC
    ) latest
    LEFT JOIN "RegistrationAttendee" attendee
      ON attendee."id" = latest."attendeeId" AND attendee."personId" = latest."personId"
    LEFT JOIN "Registration" registration
      ON registration."id" = attendee."registrationId" AND registration."status"::text IN ('SUBMITTED', 'CONFIRMED', 'WAITLISTED')
    LEFT JOIN "Person" child ON child."id" = latest."personId"
    WHERE latest."granted" AND (registration."id" IS NULL OR child."anonymizedAt" IS NOT NULL)`;
}

/**
 * A cancellation, substitution or anonymization withdraws that child's yes. These happen in many places, so this is applied
 * before event photos or their permissions are read, rather than at each of those places. Writing the No row makes it
 * happen once, so photos staff approve again stay approved.
 */
export async function withdrawEndedPhotoPermissions(eventId: string) {
  if ((await endedYesAnswers(getPrisma(), eventId)).length === 0) return;
  await getPrisma().$transaction(async (tx) => {
    await lockEventPhotos(tx, eventId);
    const ended = await endedYesAnswers(tx, eventId);
    if (ended.length === 0) return;
    // In one statement each, so cancelling a large registration list cannot run the transaction out of time.
    const answeredAt = new Date();
    await tx.eventPhotoConsent.createMany({
      data: ended.map((answer) => ({ eventId, ...answer, granted: false, registrationEnded: true, answeredAt })),
    });
    await writeAuditLog({
      eventId,
      action: "EVENT_PHOTO_CONSENT_CHANGED",
      entityType: "Event",
      entityId: eventId,
      summary: `${ended.length} photo permission(s) ended with a cancellation, substitution or anonymization.`,
      metadata: { attendeeIds: ended.map((answer) => answer.attendeeId), granted: false, source: "REGISTRATION_ENDED" },
    }, tx);
    await hidePhotosAfterWithdrawal(tx, eventId, [...new Set(ended.map((answer) => answer.registrationId))]);
  });
}

/** The question for these registrations, which the caller has already authorized and which belong to one event. */
export async function getPhotoPermissionView(eventId: string, registrationIds: string[], account?: Account): Promise<PhotoPermissionView> {
  if (registrationIds.length === 0 || !(await eventPhotosEnabled(eventId))) return hiddenView;
  await withdrawEndedPhotoPermissions(eventId);
  const registrations = await familyRegistrations({ eventId, id: { in: registrationIds } });
  if (registrations.length === 0) return hiddenView;
  const accountIsMinor = account ? await accountIsKnownMinor(account) : false;
  const children = (await childrenOf(registrations)).filter((child) => !accountIsMinor || child.answer === true);
  return {
    enabled: true,
    helpEmail: await photoHelpEmail(registrations[0]!.event.helpEmail),
    wordingVersion: CHILD_PHOTO_PERMISSION_VERSION,
    withdrawOnly: isArchivedReadOnly(registrations[0]!.event),
    children: children.map(({ attendeeId, name, answer, answerId }) => ({ attendeeId, name, answer, answerId })),
  };
}

/**
 * Records changed answers as new history rows. A No is always accepted for a child with a recorded yes. A withdrawn
 * yes hides, in the same transaction, approved photos that show other people's children, and this family's own photos,
 * until staff approve them again. A yes that has to be refused does not stop the other answers: they are saved first
 * and the refusal is reported after. On an archived event (#159) only a No is accepted.
 */
export async function answerPhotoPermission(input: {
  eventId: string;
  registrationIds: string[];
  wordingVersion: number;
  answers: Record<string, PhotoPermissionAnswer>;
  actor: { account: Account } | { privateLink: true };
}) {
  if (input.registrationIds.length === 0 || !(await eventPhotosEnabled(input.eventId))) throw eventPhotoNotFound();
  if (input.wordingVersion !== CHILD_PHOTO_PERMISSION_VERSION) {
    throw new EventPhotoRequestError("WORDING_CHANGED", "The wording has changed. Reload the page and answer again.");
  }
  await withdrawEndedPhotoPermissions(input.eventId);
  const registrations = await familyRegistrations({ eventId: input.eventId, id: { in: input.registrationIds } });
  const children = new Map((await childrenOf(registrations)).map((child) => [child.attendeeId, child]));
  // Answers already on record for these registrations, whatever their status now.
  const recorded = await latestAnswers(getPrisma(), { eventId: input.eventId, registrationId: { in: input.registrationIds } });
  const entries = Object.entries(input.answers);
  // A child no longer offered (removed, or now an adult) with nothing on record is refused, but never loses the rest.
  const unknown = entries.filter(([attendeeId]) => !children.has(attendeeId) && !recorded.has(attendeeId));
  const accountId = "account" in input.actor ? input.actor.account.id : null;
  const accountIsMinor = "account" in input.actor && entries.some(([, answer]) => answer.granted)
    && (await accountIsKnownMinor(input.actor.account));
  const adultsOnly = () => new EventPhotoRequestError("UNDER_18", "Only an adult can give this permission. Ask a parent or guardian.");

  const refusal = await getPrisma().$transaction(async (tx) => {
    let refused: Error | null = unknown.length > 0 ? eventPhotoNotFound() : null;
    await lockEventPhotos(tx, input.eventId);
    const latest = await latestAnswers(tx, { eventId: input.eventId, attendeeId: { in: entries.map(([attendeeId]) => attendeeId) } });
    const withdrawnRegistrationIds = new Set<string>();
    for (const [attendeeId, { granted, previousAnswerId }] of entries) {
      if (unknown.some(([id]) => id === attendeeId)) continue;
      const child = children.get(attendeeId);
      const previous = latest.get(attendeeId);
      const own = previous && (!child || previous.personId === child.personId) ? previous : null;
      const current = own?.granted ?? null;
      // A No for someone who is not listed only ever takes back a recorded yes.
      if (current === granted) continue;
      if (granted && registrations.some((registration) => isArchivedReadOnly(registration.event))) {
        refused = new EventPhotoRequestError("EVENT_ARCHIVED", "This event is archived, so a Yes can't be given now. You can still take one back.");
        continue;
      }
      if (granted && (accountIsMinor || !child?.mayAllow)) {
        refused = adultsOnly();
        continue;
      }
      if (!child && current !== true) continue;
      // A yes must have been ticked on a page showing the answer that is still current.
      if (granted && (own?.id ?? null) !== previousAnswerId) {
        refused = new EventPhotoRequestError("PERMISSIONS_CHANGED", "This answer changed since the page was opened. Check it and save again.");
        continue;
      }
      const registrationId = child?.registrationId ?? previous!.registrationId;
      // Where the event asks for sign-in before changes, a private link alone cannot turn a No back into a Yes.
      const editPolicy = registrations.find((registration) => registration.id === registrationId)?.event.attendeeEditPolicy;
      if (!accountId && granted && current === false && editPolicy === "VERIFY_EVERY_EDIT") {
        refused = new EventPhotoRequestError("NOT_ALLOWED_NOW", "Sign in to your account to give this permission again.");
        continue;
      }
      const row = await tx.eventPhotoConsent.create({
        data: {
          eventId: input.eventId,
          registrationId,
          attendeeId,
          personId: child?.personId ?? previous!.personId,
          granted,
          wordingVersion: input.wordingVersion,
          answeredByAccountId: accountId,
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
          registrationId,
          attendeeId,
          granted,
          wordingVersion: input.wordingVersion,
          answeredByAccountId: accountId,
          source: accountId ? "ACCOUNT" : "PRIVATE_LINK",
        },
      }, tx);
      if (current === true && !granted) withdrawnRegistrationIds.add(registrationId);
    }
    if (withdrawnRegistrationIds.size > 0) await hidePhotosAfterWithdrawal(tx, input.eventId, [...withdrawnRegistrationIds]);
    return refused;
  });
  if (refusal) throw refusal;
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


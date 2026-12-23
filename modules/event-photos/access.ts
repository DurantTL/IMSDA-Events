import "server-only";

import { getPrisma } from "@/lib/prisma";
import { matchingRegistrationIdsForVerifiedEmail } from "@/modules/attendee-accounts/registrations-repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { loadBranding } from "@/modules/system-admin/branding";
import { eventPhotoNotFound } from "@/modules/event-photos/errors";
import { EVENT_PHOTO_MODULE_KEY } from "@/modules/event-photos/domain";
import { photoTakedownByEmailText } from "@/modules/event-photos/wording";

export type PhotoAccount = { id: string; verifiedEmail: string; displayName: string };

export async function photoHelpEmail(eventHelpEmail: string | null | undefined) {
  return eventHelpEmail?.trim() || (await loadBranding()).generalHelpEmail || "";
}

export function eventPhotosEnabled(eventId: string) {
  return isModuleEnabled(eventId, EVENT_PHOTO_MODULE_KEY);
}

/** The event's help email and id when it has the module on; null when it is off or the lookup fails. */
async function photoEventBySlug(slug: string) {
  // Public pages add only an extra panel or line with this, so a failed lookup leaves it out and keeps the page up.
  try {
    const event = await getPrisma().event.findUnique({ where: { slug }, select: { id: true, helpEmail: true } });
    return event && (await eventPhotosEnabled(event.id)) ? event : null;
  } catch {
    return null;
  }
}

/** The event's id when it has the module on, for a page that only knows the slug; otherwise null. */
export async function eventPhotosEventId(slug: string) {
  return (await photoEventBySlug(slug))?.id ?? null;
}

/** The line the public event page shows people without an account, or null when the module is off. */
export async function publicPhotoTakedownText(slug: string) {
  const event = await photoEventBySlug(slug);
  return event ? photoTakedownByEmailText(await photoHelpEmail(event.helpEmail)) : null;
}

/**
 * The attendee side of event photos, like the attendee community (ADR 0004): the event is published, not archived and
 * has the module on. `includeArchived` is only for the parent question, where a Yes can still be withdrawn (#159). `registrationIds` are the account's active registrations for it; empty means the account may only
 * see and remove photos it uploaded before. `allRegistrationIds` includes ended ones, for withdrawing a permission.
 */
export async function attendeePhotoEvent(
  account: PhotoAccount,
  where: { id: string } | { slug: string },
  options: { includeArchived?: boolean } = {},
) {
  const event = await getPrisma().event.findFirst({
    where: { ...where, isPublished: true, ...(options.includeArchived ? {} : { archivedAt: null }) },
    select: { id: true, slug: true, name: true, helpEmail: true },
  });
  if (!event || !(await eventPhotosEnabled(event.id))) throw eventPhotoNotFound();
  const matching = await matchingRegistrationIdsForVerifiedEmail(account.verifiedEmail);
  const registrations = matching.length === 0 ? [] : await getPrisma().registration.findMany({
    where: { eventId: event.id, id: { in: matching } },
    select: { id: true, status: true },
  });
  return {
    event,
    registrationIds: registrations.filter(({ status }) => status === "SUBMITTED" || status === "CONFIRMED").map(({ id }) => id),
    allRegistrationIds: registrations.map(({ id }) => id),
  };
}

/** Only an account registered for the event may view other people's photos, upload, or ask for a takedown. */
export async function requireRegisteredPhotoViewer(account: PhotoAccount, eventId: string) {
  const access = await attendeePhotoEvent(account, { id: eventId });
  if (access.registrationIds.length === 0) throw eventPhotoNotFound();
  return access;
}

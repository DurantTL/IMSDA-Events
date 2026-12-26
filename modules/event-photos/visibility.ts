import "server-only";

import type { Prisma } from "@prisma/client";
import { eventPhotosEnabled } from "@/modules/event-photos/access";
import { withdrawEndedPhotoPermissions } from "@/modules/event-photos/consent";

/**
 * Who may see an event photo (#314), shared by the photos pages and the community posts that carry a photo. What
 * another registered attendee may see: approved, no permission re-check, not marked for removal and no open request.
 */
export const visibleToAttendees = {
  status: "APPROVED",
  recheckRequiredAt: null,
  removalRequiredAt: null,
  storageKey: { not: null },
  takedowns: { none: { status: "OPEN" } },
} satisfies Prisma.EventPhotoWhereInput;

/** What its uploader is still shown: waiting, shared or hidden for a check, never one not approved or being removed. */
export const stillShownToUploader = {
  status: { not: "REJECTED" },
  removalRequiredAt: null,
} satisfies Prisma.EventPhotoWhereInput;

export type EventPhotoState = "WAITING" | "SHARED" | "HIDDEN" | "NOT_APPROVED";

export const photoStateSelect = {
  status: true,
  recheckRequiredAt: true,
  takedowns: { where: { status: "OPEN" }, select: { id: true } },
} satisfies Prisma.EventPhotoSelect;

export function eventPhotoState(photo: { status: string; recheckRequiredAt: Date | null; takedowns: readonly unknown[] }): EventPhotoState {
  if (photo.status === "REJECTED") return "NOT_APPROVED";
  if (photo.status === "PENDING") return "WAITING";
  return photo.recheckRequiredAt || photo.takedowns.length > 0 ? "HIDDEN" : "SHARED";
}

/**
 * Whether photos may show at all for this event. Ended permissions are withdrawn first, as on every other photo read,
 * so a photo waiting for that re-check is already hidden.
 */
export async function readyEventPhotoVisibility(eventId: string) {
  if (!(await eventPhotosEnabled(eventId))) return false;
  await withdrawEndedPhotoPermissions(eventId);
  return true;
}

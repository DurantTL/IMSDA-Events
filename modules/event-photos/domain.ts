import { z } from "zod";

/** Limits, choices and request shapes for attendee event photos (#314). Pure. */
export const EVENT_PHOTO_MODULE_KEY = "event-photos" as const;
export const MAX_EVENT_PHOTOS_PER_PERSON = 20;
export const MAX_EVENT_PHOTO_CAPTION_LENGTH = 200;
export const EVENT_PHOTO_RETENTION_DAYS = 90;

export const eventPhotoChildrenChoices = ["NONE", "OWN_ONLY", "OTHERS"] as const;
export type EventPhotoChildrenChoice = (typeof eventPhotoChildrenChoices)[number];

export const eventPhotoChildrenLabels: Record<EventPhotoChildrenChoice, string> = {
  NONE: "No children are shown",
  OWN_ONLY: "Only my own children are shown",
  OTHERS: "It includes other children (event staff will check permission)",
};

export const eventPhotoTakedownReasons = ["CHILD", "PRIVACY", "COPYRIGHT", "OTHER"] as const;
export const eventPhotoTakedownLabels: Record<(typeof eventPhotoTakedownReasons)[number], string> = {
  CHILD: "It shows a child who should not be shown",
  PRIVACY: "It shows me or someone who does not want to be shown",
  COPYRIGHT: "Copyright: it is not the uploader's photo to share",
  OTHER: "Another reason",
};

const trimmedId = z.string().trim().min(1).max(100);

/** The fields sent with an uploaded file. A box that was not ticked is simply absent. */
export const eventPhotoUploadFieldsSchema = z.object({
  childrenShown: z.enum(eventPhotoChildrenChoices, { message: "Say whether children are shown." }),
  caption: z.string().trim().max(MAX_EVENT_PHOTO_CAPTION_LENGTH, `Keep the description to ${MAX_EVENT_PHOTO_CAPTION_LENGTH} characters or fewer.`).default(""),
  adultConfirmed: z.literal("yes", { message: "Confirm that you are 18 or older." }),
  ownChildrenPermission: z.literal("yes").optional(),
  /** Sent by the community's share box: the photo also becomes a community post. */
  shareToCommunity: z.literal("yes").optional(),
}).refine((value) => value.childrenShown !== "OWN_ONLY" || value.ownChildrenPermission === "yes", {
  message: "Tick the parent or guardian permission to share a photo of your own children.",
  path: ["ownChildrenPermission"],
});
export type EventPhotoUploadFields = z.infer<typeof eventPhotoUploadFieldsSchema>;

export const eventPhotoTakedownSchema = z.strictObject({
  reason: z.enum(eventPhotoTakedownReasons),
  detail: z.string().trim().max(500).optional().default(""),
});

export const staffEventPhotoActionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("APPROVE"),
    photoId: trimmedId,
    childrenConfirmed: z.boolean().default(false),
    /** How many No answers existed when the staff page read the permission list, so a newer one is not approved over. */
    withdrawalsSeen: z.number().int().min(0),
  }),
  z.strictObject({ action: z.literal("REJECT"), photoId: trimmedId }),
  z.strictObject({ action: z.literal("REMOVE"), photoId: trimmedId }),
  z.strictObject({ action: z.literal("DISMISS_TAKEDOWN"), takedownId: trimmedId }),
]);

export const photoPermissionAnswersSchema = z.strictObject({
  wordingVersion: z.number().int(),
  answers: z.record(trimmedId, z.strictObject({ granted: z.boolean(), previousAnswerId: trimmedId.nullable() }))
    .refine((value) => Object.keys(value).length <= 100, "Too many answers."),
});
export type PhotoPermissionAnswer = z.infer<typeof photoPermissionAnswersSchema>["answers"][string];

/** Only the boxes the person changed, each with the answer the page was showing. */
export function changedPhotoAnswers(
  children: ReadonlyArray<{ attendeeId: string; answer: boolean | null; answerId: string | null }>,
  ticked: Record<string, boolean>,
): Record<string, PhotoPermissionAnswer> {
  return Object.fromEntries(children
    .filter((child) => (ticked[child.attendeeId] ?? false) !== (child.answer === true))
    .map((child) => [child.attendeeId, { granted: ticked[child.attendeeId] ?? false, previousAnswerId: child.answerId }]));
}

export const RECENT_EVENT_PHOTOS = 12;

/**
 * The newest photos the viewer's photos page already shows (#314), for the community: approved ones from others and the
 * viewer's own, except ones not approved. It only reorders what `getAttendeePhotoPage` allowed.
 */
export function recentEventPhotos<
  Shared extends { id: string; createdAt: string },
  Own extends { id: string; createdAt: string; state: string },
>(view: { shared: readonly Shared[]; mine: readonly Own[] }, leftOut: ReadonlySet<string> = new Set()): Array<Shared | Own> {
  return [...view.shared, ...view.mine.filter((photo) => photo.state !== "NOT_APPROVED")]
    .filter((photo) => !leftOut.has(photo.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .slice(0, RECENT_EVENT_PHOTOS);
}

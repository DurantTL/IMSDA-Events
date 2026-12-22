import { z } from "zod";
import { CLUB_MESSAGE_REQUEST_ID_MAX } from "@/modules/club-messages/domain";
import { clubMessageAudienceSchema } from "@/modules/club-messages/schemas";

/** Asking who a club draft would reach (#2190, step 5). The audience is chosen at send time; a draft stores none. */
export const clubDraftSendPreviewSchema = z.object({ audience: clubMessageAudienceSchema }).strict();

export const clubDraftSendSchema = z.object({
  /** The screen's own id for this press; a repeat of the same id returns the first result instead of sending again. */
  requestId: z.string().trim().min(8, "Reload the page and try again.").max(CLUB_MESSAGE_REQUEST_ID_MAX, "Reload the page and try again.").regex(/^[A-Za-z0-9_-]+$/, "Reload the page and try again."),
  audience: clubMessageAudienceSchema,
  /** The count the person confirmed. The server counts again and refuses when it is not the same. */
  expectedRecipientCount: z.number().int().min(1, "There is no one to send to.").max(100000),
  /** An explicit yes. Anything else is refused. */
  confirm: z.literal(true, { error: "Confirm the send first." }),
}).strict();

export type ClubDraftSendInput = z.infer<typeof clubDraftSendSchema>;

/** The club a staff send goes to. Validated again on the server against who the sender may email; never trusted as a scope. */
const staffTargetClubId = z.string().trim().min(1, "Choose a club.").max(64, "Choose a club.");

/** An Area Coordinator's send (#2248): the same preview and send as a club's own, for one chosen club. */
export const staffDraftSendPreviewSchema = clubDraftSendPreviewSchema.extend({ organizationId: staffTargetClubId }).strict();
export const staffDraftSendSchema = clubDraftSendSchema.extend({ organizationId: staffTargetClubId }).strict();

export type StaffDraftSendInput = z.infer<typeof staffDraftSendSchema>;

/** The most clubs one staff send may name; comfortably above the number of clubs in the conference. */
export const STAFF_SEND_CLUBS_MAX = 500;
const staffTargetClubIds = z.array(staffTargetClubId).min(1, "Choose a club.").max(STAFF_SEND_CLUBS_MAX, "Choose fewer clubs.")
  .transform((ids) => [...new Set(ids)]);

/** A staff send (#2190): one or several chosen clubs at once. Each club is checked on the server. */
export const staffClubsSendPreviewSchema = clubDraftSendPreviewSchema.extend({ organizationIds: staffTargetClubIds }).strict();
export const staffClubsSendSchema = clubDraftSendSchema.extend({ organizationIds: staffTargetClubIds }).strict();

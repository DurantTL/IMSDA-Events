import { z } from "zod";
import {
  CLUB_MESSAGE_BODY_MAX,
  ADVENTURER_MESSAGE_CLASS_LEVELS,
  CLUB_MESSAGE_CLASS_LEVELS,
  CLUB_MESSAGE_REQUEST_ID_MAX,
  CLUB_MESSAGE_STAFF_TYPES,
  CLUB_MESSAGE_SUBJECT_MAX,
  hasControlCharacters,
  normalizeClubMessageBody,
  normalizeClubMessageSubject,
} from "@/modules/club-messages/domain";

/** The audience choice. At least one group is on; `unitIds` is the hook for units and must stay empty until they exist. */
export const clubMessageAudienceSchema = z.object({
  parents: z.boolean({ error: "Choose who to send to." }),
  staff: z.boolean({ error: "Choose who to send to." }),
  classLevels: z.array(z.enum([...CLUB_MESSAGE_CLASS_LEVELS, ...ADVENTURER_MESSAGE_CLASS_LEVELS], { error: "Choose a class from the list." })).max(CLUB_MESSAGE_CLASS_LEVELS.length + ADVENTURER_MESSAGE_CLASS_LEVELS.length).default([]),
  staffTypes: z.array(z.enum(CLUB_MESSAGE_STAFF_TYPES, { error: "Choose club staff or other adults." })).max(CLUB_MESSAGE_STAFF_TYPES.length).default([]),
  unitIds: z.array(z.string()).max(0, "Units are not available yet.").default([]),
}).strict().refine((value) => value.parents || value.staff, { message: "Choose parents or guardians, club staff, or both.", path: ["parents"] })
  .transform((value) => ({
    ...value,
    classLevels: [...new Set(value.classLevels)],
    staffTypes: [...new Set(value.staffTypes)],
  }));

export const clubMessagePreviewSchema = z.object({
  audience: clubMessageAudienceSchema,
  subject: z.string().max(CLUB_MESSAGE_SUBJECT_MAX * 4, `The subject can be at most ${CLUB_MESSAGE_SUBJECT_MAX} characters.`).default(""),
  body: z.string().max(CLUB_MESSAGE_BODY_MAX * 2, `The message can be at most ${CLUB_MESSAGE_BODY_MAX} characters.`).default(""),
}).strict().superRefine((value, ctx) => {
  // The same limits as a send, after the same tidying, so a preview never accepts what the send would refuse.
  if (normalizeClubMessageSubject(value.subject).length > CLUB_MESSAGE_SUBJECT_MAX) ctx.addIssue({ code: "custom", path: ["subject"], message: `The subject can be at most ${CLUB_MESSAGE_SUBJECT_MAX} characters.` });
  if (normalizeClubMessageBody(value.body).length > CLUB_MESSAGE_BODY_MAX) ctx.addIssue({ code: "custom", path: ["body"], message: `The message can be at most ${CLUB_MESSAGE_BODY_MAX} characters.` });
  if (hasControlCharacters(value.subject)) ctx.addIssue({ code: "custom", path: ["subject"], message: "The subject can't hold line breaks or control characters." });
  if (hasControlCharacters(value.body)) ctx.addIssue({ code: "custom", path: ["body"], message: "The message can't hold control characters." });
});

export const clubMessageSendSchema = z.object({
  /** The client's own id for this send; a repeat of the same id returns the first result instead of sending again. */
  requestId: z.string().trim().min(8, "Reload the page and try again.").max(CLUB_MESSAGE_REQUEST_ID_MAX, "Reload the page and try again.").regex(/^[A-Za-z0-9_-]+$/, "Reload the page and try again."),
  audience: clubMessageAudienceSchema,
  subject: z.string()
    .transform(normalizeClubMessageSubject)
    .pipe(z.string()
      .min(1, "Enter a subject.")
      .max(CLUB_MESSAGE_SUBJECT_MAX, `The subject can be at most ${CLUB_MESSAGE_SUBJECT_MAX} characters.`)
      .refine((value) => !hasControlCharacters(value), "The subject can't hold line breaks or control characters.")),
  body: z.string()
    .transform(normalizeClubMessageBody)
    .pipe(z.string()
      .min(1, "Write a message.")
      .max(CLUB_MESSAGE_BODY_MAX, `The message can be at most ${CLUB_MESSAGE_BODY_MAX} characters.`)
      .refine((value) => !hasControlCharacters(value), "The message can't hold control characters.")),
}).strict();

export type ClubMessageAudienceInput = z.infer<typeof clubMessageAudienceSchema>;
export type ClubMessageSendInput = z.infer<typeof clubMessageSendSchema>;

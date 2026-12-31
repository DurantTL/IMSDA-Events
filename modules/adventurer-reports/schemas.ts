import { z } from "zod";

export const adventurerReportInputSchema = z.object({
  status: z.enum(["DRAFT", "SUBMITTED"]),
  answers: z.record(z.string().max(80), z.unknown()),
  /** The saved version the page was showing; null for a new report. */
  updatedAt: z.string().max(40).nullable(),
  /** The Area Coordinator's decision time the page was showing, so a submit never wipes a decision it did not see. */
  reviewedAt: z.string().max(40).nullable().default(null),
});

export type AdventurerReportInput = z.infer<typeof adventurerReportInputSchema>;

export const adventurerSettingInputSchema = z.object({
  enabled: z.boolean(),
  areaReview: z.boolean(),
  startMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose the first month.").nullable(),
  dueDay: z.number().int().min(1, "The due day is from 1 to 28.").max(28, "The due day is from 1 to 28.").nullable(),
});

export type AdventurerSettingInput = z.infer<typeof adventurerSettingInputSchema>;

/** The body of the Area Coordinator's review route. Strict: nothing else can be sent. */
export const adventurerReviewInputSchema = z.object({
  organizationId: z.string().trim().min(1).max(64),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "That month isn't valid."),
  outcome: z.enum(["OK", "RETURNED"]),
  /** The report's `updatedAt` as the coordinator saw it; a report that changed since is refused. */
  version: z.string().min(1).max(40),
  /** The earlier decision the coordinator saw; null for none. A decision made since is refused. */
  reviewedAt: z.string().max(40).nullable(),
  note: z.string().max(2000).optional(),
  /** The page said the note is emailed. A page opened before it did never sends this. */
  emailReason: z.boolean().optional(),
}).strict();

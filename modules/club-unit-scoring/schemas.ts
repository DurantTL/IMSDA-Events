import { z } from "zod";
import {
  SCORING_ENTRIES_MAX,
  SCORING_ITEM_NAME_MAX,
  SCORING_ITEM_POINTS_MAX,
  normalizeScoringItemName,
} from "@/modules/club-unit-scoring/domain";

const noControl = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const name = z.string()
  .transform(normalizeScoringItemName)
  .pipe(z.string().min(1, "Enter a name.").max(SCORING_ITEM_NAME_MAX, `The name can be at most ${SCORING_ITEM_NAME_MAX} characters.`).refine(noControl, "The name can't hold control characters."));
const points = z.number({ error: "Enter the points." }).int("Enter a whole number.").min(1, "Enter at least 1.").max(SCORING_ITEM_POINTS_MAX, `Enter at most ${SCORING_ITEM_POINTS_MAX}.`);
const id = z.string().trim().min(1).max(64);

export const clubScoringItemCreateSchema = z.object({ name, points }).strict();
export const clubScoringItemUpdateSchema = z.object({ name: name.optional(), points: points.optional() }).strict()
  .refine((value) => Object.keys(value).length > 0, "Send at least one change.");

/** The whole grid for one meeting: a blank cell is `null` and means no score. A save replaces what the meeting had. */
export const clubMeetingScoresSchema = z.object({
  scores: z.array(z.object({
    unitId: id,
    itemId: id,
    points: z.number({ error: "Enter the points." }).int("Enter a whole number.").min(0, "Points can't be negative.").max(SCORING_ITEM_POINTS_MAX).nullable(),
  }).strict()).max(SCORING_ENTRIES_MAX),
}).strict();

export type ClubScoringItemCreateInput = z.infer<typeof clubScoringItemCreateSchema>;
export type ClubScoringItemUpdateInput = z.infer<typeof clubScoringItemUpdateSchema>;
export type ClubMeetingScoresInput = z.infer<typeof clubMeetingScoresSchema>;

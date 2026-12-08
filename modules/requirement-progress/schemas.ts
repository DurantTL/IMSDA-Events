import { z } from "zod";
import { REQUIREMENT_NOTE_MAX } from "@/modules/requirement-progress/domain";

const requirementKey = z.string().trim().min(1, "Choose a requirement.").max(200);
const calendarDay = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a real date.");

/** Ticking one requirement (#1689): the date it was done, and an optional note. The signer is always the signed-in leader. */
export const tickRequirementSchema = z.object({
  requirementKey,
  completedOn: calendarDay,
  note: z.string().trim().max(REQUIREMENT_NOTE_MAX, `Keep the note to ${REQUIREMENT_NOTE_MAX} characters or fewer.`).default(""),
}).strict();

export const untickRequirementSchema = z.object({ requirementKey }).strict();

/** "Mark honor complete": a date is optional; the last tick is used when it is blank. */
export const completeHonorSchema = z.object({
  completionDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$|^$/, "Enter a real date.").default(""),
}).strict();

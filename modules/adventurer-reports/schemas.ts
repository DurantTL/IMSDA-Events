import { z } from "zod";

export const adventurerReportInputSchema = z.object({
  status: z.enum(["DRAFT", "SUBMITTED"]),
  answers: z.record(z.string().max(80), z.unknown()),
  /** The saved version the page was showing; null for a new report. */
  updatedAt: z.string().max(40).nullable(),
});

export type AdventurerReportInput = z.infer<typeof adventurerReportInputSchema>;

export const adventurerSettingInputSchema = z.object({
  enabled: z.boolean(),
  startMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose the first month.").nullable(),
  dueDay: z.number().int().min(1, "The due day is from 1 to 28.").max(28, "The due day is from 1 to 28.").nullable(),
});

export type AdventurerSettingInput = z.infer<typeof adventurerSettingInputSchema>;

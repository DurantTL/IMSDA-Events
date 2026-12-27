import { z } from "zod";

/** Every record takes a per-person-and-honor lock, so one save is capped well under the database's lock table. */
export const GRID_IMPORT_MAX_RECORDS = 3_000;

export const honorsGridSaveSchema = z.object({
  records: z.array(z.object({
    memberId: z.string().min(1).max(64),
    honorId: z.string().min(1).max(64),
    meaning: z.enum(["HAS", "NEEDS", "IN_PROGRESS"]),
  }).strict())
    .min(1, "There is nothing to save yet.")
    .max(GRID_IMPORT_MAX_RECORDS, `Save at most ${GRID_IMPORT_MAX_RECORDS.toLocaleString("en-US")} honors at once. Split the spreadsheet.`),
}).strict();

export const honorsGridUndoSchema = z.object({ batchId: z.string().uuid() }).strict();

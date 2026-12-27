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

export const honorArchiveAddSchema = z.object({
  entries: z.array(z.object({
    name: z.string().trim().min(1).max(120),
    honorIds: z.array(z.string().min(1).max(64)).min(1).max(800),
  }).strict())
    .min(1, "There is nothing to add yet.")
    .max(500, "Add at most 500 names at once."),
}).strict().refine((body) => body.entries.reduce((total, entry) => total + entry.honorIds.length, 0) <= 10_000, "That is too many honors at once. Split the spreadsheet.");

export const honorArchiveDeleteSchema = z.union([
  z.object({ nameKey: z.string().min(1).max(200) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

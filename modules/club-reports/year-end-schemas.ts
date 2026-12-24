import { z } from "zod";
import { yearEndFieldKeys } from "@/modules/club-reports/year-end-domain";

const count = z.number().int().min(0, "Counts can't be negative.").max(9999).nullable();

const valuesShape = Object.fromEntries(yearEndFieldKeys.map((key) => [key, count.optional()])) as Record<string, z.ZodOptional<z.ZodNullable<z.ZodNumber>>>;

/**
 * A Year-End Report as the club submits it (#607). `values` carries only the
 * numbers the person changed (a field left out keeps what is saved); the server
 * works out overrides and every total. Totals sent by a browser are rejected
 * (`strict`), never trusted.
 */
export const yearEndReportInputSchema = z.object({
  contactName: z.string().trim().max(120).default(""),
  // The three phones are judged against the saved report's phones by `saveYearEndReport` (#871), so an old saved
  // number does not block a save that did not touch it.
  contactWorkPhone: z.string().trim().max(40).default(""),
  contactHomePhone: z.string().trim().max(40).default(""),
  contactCellPhone: z.string().trim().max(40).default(""),
  // The email's format is checked here; its length against the shared cap, and the saved one's grandfathering, in `saveYearEndReport` (#871).
  contactEmail: z.string().trim().max(200).default(""),
  values: z.object(valuesShape).strict(),
  status: z.enum(["DRAFT", "SUBMITTED"]),
  /** The `updatedAt` of the report the form loaded, or null when there was none. A save over a newer report is refused. */
  updatedAt: z.string().max(40).nullable().optional(),
}).strict().superRefine((report, context) => {
  if (report.contactEmail && !z.email().safeParse(report.contactEmail).success) {
    context.addIssue({ code: "custom", path: ["contactEmail"], message: "Enter a valid email address." });
  }
  if (report.status !== "SUBMITTED") return;
  if (report.contactName.length < 2) {
    context.addIssue({ code: "custom", path: ["contactName"], message: "Enter the name of the person submitting the report." });
  }
  if (!report.contactEmail) {
    context.addIssue({ code: "custom", path: ["contactEmail"], message: "Enter an email address." });
  }
});

export type YearEndReportInput = z.infer<typeof yearEndReportInputSchema>;

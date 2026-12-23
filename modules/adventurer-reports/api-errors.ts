import { ZodError } from "zod";
import { logError } from "@/lib/logger";
import { AccessDeniedError } from "@/modules/access/authorization";
import { AdventurerReportError } from "@/modules/adventurer-reports/repository";
import { RosterAccessError } from "@/modules/club-rosters/access";

export function adventurerReportApiError(error: unknown, action: string) {
  if (error instanceof ZodError) {
    return Response.json({ error: "INVALID_ADVENTURER_REPORT", message: error.issues[0]?.message }, { status: 400 });
  }
  if (error instanceof RosterAccessError || error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof AdventurerReportError) {
    const status = error.code === "ADVENTURER_REPORT_CONFLICT" ? 409 : error.code === "ADVENTURER_REPORT_NOT_AVAILABLE" ? 404 : 400;
    return Response.json({ error: error.code, message: error.message, issues: error.issues }, { status });
  }
  logError(`${action} failed`, error);
  return Response.json({ error: "ADVENTURER_REPORT_FAILED", message: `${action} could not be completed.` }, { status: 500 });
}

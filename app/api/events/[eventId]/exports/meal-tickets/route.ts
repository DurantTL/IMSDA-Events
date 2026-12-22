import { writeAuditLog } from "@/modules/audit/audit-service";
import { mealRoute } from "@/modules/meals/api";
import { mealTicketsCsv } from "@/modules/meals/view-repository";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { eventFileScope } from "@/modules/reporting/export-scope";

/**
 * Meal tickets in the conference café scanner's import format (#916): one row per ticket (a selection of 3 is three
 * rows) with stable `MT-` ids, exactly the scanner's columns. Active, ticketed selections of a submitted or confirmed
 * registration only. `reg_id` is the registration's confirmation code, the same text the Camp Meeting wristband QR code
 * carries (#683). The per-selection summary is `exports/meal-ticket-summary`. Written by the shared CSV writer, so
 * spreadsheet formulas are defused. VIEW_REPORTS, like the kitchen report. Each download is audited with a count only,
 * never a name.
 */
export const GET = mealRoute("VIEW_REPORTS", "Exporting meal tickets", async ({ eventId, userId }) => {
  const csv = await mealTicketsCsv(eventId);
  await writeAuditLog({
    eventId,
    actorUserId: userId,
    action: "MEAL_TICKETS_CSV_EXPORTED",
    entityType: "Event",
    entityId: eventId,
    summary: "Downloaded the meal tickets CSV for the café scanner.",
    metadata: { rowCount: Math.max(0, (csv.match(/\r\n/g)?.length ?? 1) - 1) },
  });
  return csvDownloadResponse(csv, exportFileName({ scope: await eventFileScope(eventId), kind: "meal-tickets" }));
}, { mutates: false });

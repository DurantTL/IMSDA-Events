import { getCurrentSession } from "@/modules/access/current-session";
import { toCsv } from "@/modules/reporting/csv";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";
import { parseDateRange, summaryCsvRows, transactionCsvRows } from "@/modules/payments/money-across-events-domain";
import { exportMoneyAcrossEvents, listMoneyReportEvents, loadSquareReadState } from "@/modules/payments/money-across-events-repository";

/**
 * Money across several events as a CSV: `kind=summary` (totals per event and combined) or `kind=transactions` (every
 * recorded payment and refund). Events are limited to those where the signed-in user has MANAGE_FINANCE. Amounts and our own reference codes only; no names or contact details.
 */
async function getHandler(request: Request) {
  try {
    const { user } = await getCurrentSession();
    if (!user) return Response.json({ error: "AUTHENTICATION_REQUIRED", message: "Sign in to continue." }, { status: 401 });
    const available = await listMoneyReportEvents(user);
    if (available.length === 0) {
      return Response.json({ error: "PERMISSION_DENIED", message: "You do not have access to money reports." }, { status: 403 });
    }
    const params = new URL(request.url).searchParams;
    const kind = params.get("kind") === "transactions" ? "transactions" : "summary";
    const range = parseDateRange(params.get("from") ?? undefined, params.get("to") ?? undefined);
    const all = params.get("all") === "1";
    const chosen = params.getAll("chosen");
    if (!all && chosen.length === 0) return Response.json({ error: "NO_EVENTS_CHOSEN", message: "Choose at least one event." }, { status: 400 });
    // A file with an event silently missing would read as a smaller total, so it is refused instead.
    const allowed = new Set(available.map((event) => event.id));
    if (!all && chosen.some((id) => !allowed.has(id))) {
      return Response.json({ error: "PERMISSION_DENIED", message: "One of the chosen events is not available to you." }, { status: 403 });
    }
    const data = await exportMoneyAcrossEvents(user, all ? null : chosen, range, kind);
    const squareState = await loadSquareReadState();
    const rows = kind === "transactions" ? transactionCsvRows(data, squareState) : summaryCsvRows(data, squareState);
    return csvDownloadResponse(toCsv(rows), exportFileName({ scope: "events", kind: `money-${kind}` }));
  } catch (error) {
    logError("Exporting money across events failed", error);
    return Response.json({ error: "MONEY_REPORT_FAILED", message: "The money report could not be downloaded." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);

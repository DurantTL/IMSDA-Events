import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { ClubLedgerError } from "@/modules/club-ledger/repository";

/** Route errors for the club ledger (#1693): a missing line or switched-off feature as 404, a role without it as 403, a voided line as 409, the rest through the roster's mapping. */
export function clubLedgerApiError(error: unknown, action: string) {
  if (error instanceof ClubLedgerError) {
    const status = error.code === "NOT_ALLOWED" ? 403
      : error.code === "ALREADY_VOIDED" || error.code === "DUES_LINKED" || error.code === "DUPLICATE_KEY" || error.code === "RECEIPT_EXISTS" || error.code === "RECEIPT_EXPIRED" ? 409
        : error.code === "FILE_TOO_LARGE" ? 413
          : error.code === "FILE_REQUIRED" || error.code === "FILE_EMPTY" || error.code === "FILE_TYPE_NOT_ALLOWED" ? 422
            : 404;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  return rosterApiError(error, action);
}

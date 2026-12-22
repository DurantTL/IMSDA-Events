import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { ClubDocumentError } from "@/modules/club-documents/repository";

const STATUS: Record<ClubDocumentError["code"], number> = {
  FEATURE_OFF: 404,
  DOCUMENT_NOT_FOUND: 404,
  FILE_REQUIRED: 422,
  FILE_EMPTY: 422,
  FILE_TYPE_NOT_ALLOWED: 422,
  FILE_TOO_LARGE: 413,
  FILE_REJECTED: 422,
  SCAN_UNAVAILABLE: 503,
  TOTAL_LIMIT: 409,
  COUNT_LIMIT: 409,
};

/** Route errors for club documents (#1708): a refused file as 4xx with a plain message, a full store as 409, a missing file as 404, the rest through the roster's mapping. */
export function clubDocumentApiError(error: unknown, action: string) {
  if (error instanceof ClubDocumentError) {
    return Response.json({ error: error.code, message: error.message }, { status: STATUS[error.code], headers: { "Cache-Control": "private, no-store" } });
  }
  return rosterApiError(error, action);
}

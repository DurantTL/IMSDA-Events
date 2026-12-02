import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { ClubMessageError } from "@/modules/club-messages/repository";

const STATUS: Record<ClubMessageError["code"], number> = {
  FEATURE_OFF: 404,
  NOT_ALLOWED: 403,
  DAILY_LIMIT: 429,
  NO_RECIPIENTS: 422,
  EMAIL_NOT_CONFIGURED: 503,
  REQUEST_CONFLICT: 409,
};

/** Route errors for club messages (#1691): its own refusals with their own status, everything else through the roster's mapping. */
export function clubMessageApiError(error: unknown, action: string) {
  if (error instanceof ClubMessageError) {
    return Response.json({ error: error.code, message: error.message }, { status: STATUS[error.code] });
  }
  return rosterApiError(error, action);
}

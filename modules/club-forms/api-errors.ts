import { ZodError } from "zod";
import { logError, logWarn } from "@/lib/logger";
import { DataKeyUnavailableError, SecretBoxError } from "@/lib/secret-box";
import { AccessDeniedError } from "@/modules/access/authorization";
import { ClubFormError, formBusyError, isLockTimeoutError } from "@/modules/club-forms/errors";
import { RosterAccessError } from "@/modules/club-rosters/access";
import { readRosterJson, RosterBodyError } from "@/modules/club-rosters/api-errors";

export { readRosterJson as readClubFormJson };

const statusByCode: Record<ClubFormError["code"], number> = {
  TEMPLATE_NOT_FOUND: 404,
  CLUB_NOT_FOUND: 404,
  SUBMISSION_NOT_FOUND: 404,
  LINK_NOT_FOUND: 404,
  LINK_UNAVAILABLE: 404,
  LINK_HAS_ANSWERS: 409,
  MEMBER_NOT_FOUND: 404,
  FORBIDDEN: 403,
  FILE_NOT_FOUND: 404,
  FILE_CHECK_UNAVAILABLE: 503,
  REQUEST_TOO_LARGE: 413,
  VALIDATION_FAILED: 400,
  ALREADY_SUBMITTED: 409,
  EMAIL_NOT_CONFIGURED: 503,
  ENCRYPTION_NOT_CONFIGURED: 503,
  DATA_KEY_UNAVAILABLE: 503,
  SENSITIVE_UNREADABLE: 500,
  INVALID_TEMPLATE: 500,
  TEMPLATE_NEEDS_SYNC: 409,
  TEMPLATE_CHANGED: 409,
  FORM_BUSY: 503,
  FORM_UNAVAILABLE: 503,
  ROSTER_ADD_UNAVAILABLE: 409,
  ALREADY_ON_ROSTER: 409,
  DUPLICATE_ON_ROSTER: 409,
  APPLICATION_OFF: 409,
  APPLICATION_CLOSED: 409,
  DRAFT_CHANGED: 409,
  OUTING_NOT_FOUND: 404,
  OUTING_CLOSED: 409,
  SLIP_TEMPLATE_OFF: 409,
  OUTING_ALREADY_SENT: 409,
  OUTING_ALREADY_SIGNED: 409,
  OUTING_LOCKED: 409,
  OUTING_CHANGED: 409,
  MADE_FORM_NOT_FOUND: 404,
  MADE_FORM_CLOSED: 409,
  MADE_FORM_LOCKED: 409,
  MADE_FORM_ALREADY_SENT: 409,
  MADE_FORM_ALREADY_ANSWERED: 409,
  MADE_FORM_NOT_COPYABLE: 409,
  MADE_FORM_SAMPLE_NOT_FOUND: 404,
  MADE_FORM_HELPER_NOT_ELIGIBLE: 400,
  MADE_FORM_HELP_EXISTS: 409,
  MADE_FORM_HELP_NOT_FOUND: 404,
  DELETION_REQUEST_NOT_FOUND: 404,
  DELETION_REQUEST_EXISTS: 409,
  DELETION_REQUEST_CLOSED: 409,
  UNDER_LEGAL_HOLD: 409,
};

/**
 * One error mapper for the club forms routes. It never logs a request body
 * (which can hold sensitive answers) and never echoes an answer back.
 */
export function clubFormApiError(error: unknown, action: string) {
  if (error instanceof ZodError) {
    return Response.json({ error: "INVALID_CLUB_FORM_REQUEST", message: error.issues[0]?.message ?? "Check the form and try again." }, { status: 400 });
  }
  if (error instanceof RosterBodyError) {
    return Response.json({ error: error.code, message: error.message }, { status: 400 });
  }
  if (error instanceof RosterAccessError || error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof ClubFormError) {
    // Never the request body: an error carries a code and a fixed message only.
    if (statusByCode[error.code] === 503) logError(action, error);
    return Response.json(
      { error: error.code, message: error.message, ...(error.issues.length > 0 ? { issues: error.issues } : {}) },
      { status: statusByCode[error.code], ...(error.code === "FORM_BUSY" || error.code === "FORM_UNAVAILABLE" ? { headers: { "Retry-After": "60" } } : {}) },
    );
  }
  if (isLockTimeoutError(error)) {
    logError(action, error);
    const busy = formBusyError();
    return Response.json({ error: busy.code, message: busy.message }, { status: statusByCode.FORM_BUSY, headers: { "Retry-After": "60" } });
  }
  if (error instanceof DataKeyUnavailableError) {
    // Expected while the key is down, and the keyring already logs it once: no error line per request.
    logWarn(`${action}: locked, the personal-data key is unavailable`);
    return Response.json(
      { error: "DATA_KEY_UNAVAILABLE", message: "This can't be saved or shown right now because protected answers are locked. Please try again in a few minutes." },
      { status: 503, headers: { "Retry-After": "60" } },
    );
  }
  if (error instanceof SecretBoxError) {
    logError(action, error);
    return Response.json({ error: "ENCRYPTION_NOT_CONFIGURED", message: "Encryption isn't set up on this server." }, { status: 503 });
  }
  logError(`${action} failed`, error);
  return Response.json({ error: "CLUB_FORM_REQUEST_FAILED", message: `${action} could not be completed.` }, { status: 500 });
}

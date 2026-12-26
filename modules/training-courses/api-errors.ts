import { AccessDeniedError } from "@/modules/access/authorization";
import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { CourseError } from "@/modules/training-courses/errors";

/** Route errors for training courses (#493): a full list or a changed course as 409, a person not on the roster as 400, a missing course or a feature that is off as 404. */
export function courseApiError(error: unknown, action: string) {
  if (error instanceof CourseError) {
    const status = error.code === "LIMIT_REACHED" || error.code === "CONFLICT" ? 409 : error.code === "TARGET_NOT_FOUND" ? 400 : 404;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
  return rosterApiError(error, action);
}

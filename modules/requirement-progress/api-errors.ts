import { RequirementProgressError } from "@/modules/requirement-progress/repository";
import { memberHonorApiError } from "@/modules/honors/member-honor-api-errors";

const status = {
  FEATURE_OFF: 404,
  MEMBER_NOT_FOUND: 404,
  HONOR_NOT_FOUND: 404,
  NO_REQUIREMENTS: 404,
  REQUIREMENT_NOT_FOUND: 404,
  INVALID: 400,
  NOT_IN_PROGRESS: 409,
  SIGN_OFF_REFUSED: 403,
  ALREADY_TICKED: 409,
  NOT_TICKED: 409,
  NOT_FINISHED: 409,
} as const;

/** Requirement tracking's own errors, then the shared honor and roster access errors. */
export function requirementProgressApiError(error: unknown, action: string) {
  if (error instanceof RequirementProgressError) {
    return Response.json({ error: error.code, message: error.message }, { status: status[error.code] });
  }
  return memberHonorApiError(error, action);
}

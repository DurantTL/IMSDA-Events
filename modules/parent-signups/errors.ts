export type ParentSignupErrorCode =
  | "NOT_FOUND"
  | "UNAVAILABLE"
  | "KEY_REFUSED"
  | "VALIDATION_FAILED"
  | "STALE"
  | "BUSY"
  | "NOT_POSSIBLE"
  | "ROLE_NOT_ALLOWED";

const statuses: Record<ParentSignupErrorCode, number> = {
  NOT_FOUND: 404,
  UNAVAILABLE: 404,
  KEY_REFUSED: 403,
  VALIDATION_FAILED: 422,
  STALE: 409,
  BUSY: 409,
  NOT_POSSIBLE: 409,
  ROLE_NOT_ALLOWED: 403,
};

export class ParentSignupError extends Error {
  readonly status: number;
  constructor(public readonly code: ParentSignupErrorCode, message: string, public readonly issues: Array<{ key: string; message: string }> = []) {
    super(message);
    this.name = "ParentSignupError";
    this.status = statuses[code];
  }
}

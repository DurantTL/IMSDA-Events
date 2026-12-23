export type YouthAccountErrorCode = "NOT_AVAILABLE" | "NOT_FOUND" | "NOT_POSSIBLE" | "CODE_INVALID" | "LINK_INVALID" | "PARENT_EMAIL_SAME";

const statuses: Record<YouthAccountErrorCode, number> = {
  NOT_AVAILABLE: 404,
  NOT_FOUND: 404,
  NOT_POSSIBLE: 409,
  CODE_INVALID: 400,
  LINK_INVALID: 404,
  PARENT_EMAIL_SAME: 400,
};

export class YouthAccountError extends Error {
  readonly status: number;
  constructor(public readonly code: YouthAccountErrorCode, message: string) {
    super(message);
    this.name = "YouthAccountError";
    this.status = statuses[code];
  }
}

/** One answer for every code that can't be used, and one for every parent link. */
export const invalidYouthCode = () => new YouthAccountError("CODE_INVALID", "That code can't be used. Ask your club director for a new one.");
export const invalidParentLink = () => new YouthAccountError("LINK_INVALID", "This link can't be used.");
export const youthNotAvailable = () => new YouthAccountError("NOT_AVAILABLE", "This isn't available.");

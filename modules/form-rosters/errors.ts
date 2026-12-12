export type FormRosterErrorCode =
  | "ROSTER_NOT_FOUND"
  | "ENTRY_NOT_FOUND"
  | "ROSTER_NAME_TAKEN"
  | "ROSTER_FULL"
  | "INVALID_REQUEST"
  | "NOT_ALLOWED";

const statusByCode: Record<FormRosterErrorCode, number> = {
  ROSTER_NOT_FOUND: 404,
  ENTRY_NOT_FOUND: 404,
  ROSTER_NAME_TAKEN: 409,
  ROSTER_FULL: 409,
  INVALID_REQUEST: 400,
  NOT_ALLOWED: 403,
};

export class FormRosterError extends Error {
  readonly status: number;

  constructor(public readonly code: FormRosterErrorCode, message: string) {
    super(message);
    this.name = "FormRosterError";
    this.status = statusByCode[code];
  }
}

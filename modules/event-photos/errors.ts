export type EventPhotoRequestErrorCode =
  | "NOT_FOUND"
  | "UNDER_18"
  | "LIMIT_REACHED"
  | "FILE_REJECTED"
  | "ALREADY_REQUESTED"
  | "CHILDREN_NOT_CONFIRMED"
  | "PERMISSIONS_CHANGED"
  | "NOT_ALLOWED_NOW"
  | "WORDING_CHANGED"
  | "EVENT_ARCHIVED";

const statuses: Record<EventPhotoRequestErrorCode, number> = {
  NOT_FOUND: 404,
  UNDER_18: 403,
  LIMIT_REACHED: 409,
  FILE_REJECTED: 422,
  ALREADY_REQUESTED: 409,
  CHILDREN_NOT_CONFIRMED: 422,
  PERMISSIONS_CHANGED: 409,
  NOT_ALLOWED_NOW: 403,
  WORDING_CHANGED: 409,
  EVENT_ARCHIVED: 409,
};

export class EventPhotoRequestError extends Error {
  readonly status: number;
  constructor(public readonly code: EventPhotoRequestErrorCode, message: string) {
    super(message);
    this.name = "EventPhotoRequestError";
    this.status = statuses[code];
  }
}

export function eventPhotoNotFound() {
  return new EventPhotoRequestError("NOT_FOUND", "That photo or event page is not available.");
}

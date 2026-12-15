export type MessageDraftErrorCode =
  | "NOT_FOUND" | "STALE" | "INVALID" | "NOT_READY" | "TEST_LIMIT" | "EMAIL_NOT_CONFIGURED" | "LIMIT"
  // Sending to real people (#2190, step 5).
  | "ALREADY_SENT" | "NO_RECIPIENTS" | "RECIPIENTS_CHANGED" | "REQUEST_CONFLICT";

export class MessageDraftError extends Error {
  /** `RECIPIENTS_CHANGED` carries the new count so the screen can ask again. A count only, never a person. */
  constructor(readonly code: MessageDraftErrorCode, message: string, readonly recipientCount?: number) {
    super(message);
    this.name = "MessageDraftError";
  }
}

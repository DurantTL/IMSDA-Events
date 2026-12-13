export type MessageDraftErrorCode = "NOT_FOUND" | "STALE" | "INVALID" | "NOT_READY" | "TEST_LIMIT" | "EMAIL_NOT_CONFIGURED" | "LIMIT";

export class MessageDraftError extends Error {
  constructor(readonly code: MessageDraftErrorCode, message: string) {
    super(message);
    this.name = "MessageDraftError";
  }
}

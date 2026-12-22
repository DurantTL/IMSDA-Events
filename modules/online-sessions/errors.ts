export class OnlineSessionError extends Error {
  constructor(
    public readonly code: "NOT_FOUND" | "MODULE_OFF" | "INVALID",
    message: string,
  ) {
    super(message);
    this.name = "OnlineSessionError";
  }
}

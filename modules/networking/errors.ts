export class NetworkingError extends Error {
  constructor(
    public readonly code: "UNAVAILABLE" | "NOT_FOUND" | "NOT_ELIGIBLE" | "CONFLICT" | "INVALID" | "LIMIT",
    message: string,
    /** The form field the message belongs to, when it belongs to one. */
    public readonly field?: string,
  ) {
    super(message);
    this.name = "NetworkingError";
  }
}

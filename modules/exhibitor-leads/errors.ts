export class ExhibitorError extends Error {
  constructor(
    public readonly code: "UNAVAILABLE" | "NOT_FOUND" | "NOT_ELIGIBLE" | "INVALID",
    message: string,
  ) {
    super(message);
    this.name = "ExhibitorError";
  }
}

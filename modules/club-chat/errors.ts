export class ClubChatError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "FORBIDDEN" | "CLOSED" | "CONFLICT" | "NOT_ELIGIBLE" | "AGREEMENT", message: string) {
    super(message);
    this.name = "ClubChatError";
  }

  get status() {
    return this.code === "NOT_FOUND" ? 404 : this.code === "FORBIDDEN" || this.code === "AGREEMENT" ? 403 : 409;
  }
}

export const chatNotFound = () => new ClubChatError("NOT_FOUND", "That page could not be found.");

/** A refused or failed eAdventist sync step (#246). The message is shown to staff. */
export class EadventistSyncError extends Error {
  constructor(public readonly code: "NOT_AVAILABLE" | "RATE_LIMITED" | "FETCH_FAILED" | "GONE" | "CHANGED" | "NO_MATCH", message: string) {
    super(message);
    this.name = "EadventistSyncError";
  }
}

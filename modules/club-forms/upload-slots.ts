/**
 * Limits how many private-link uploads (#2361) this server holds in memory at once: one per link and a few in all. Kept
 * in the process, so each server instance counts its own.
 */

export const CLUB_FORM_UPLOADS_AT_ONCE = 3;
export const CLUB_FORM_UPLOAD_RETRY_SECONDS = 10;

const receiving = new Set<string>();

/** Returns the function that frees the place, or null when this link or the server is already at its limit. */
export function takeClubFormUploadSlot(linkToken: string): (() => void) | null {
  if (receiving.has(linkToken) || receiving.size >= CLUB_FORM_UPLOADS_AT_ONCE) return null;
  receiving.add(linkToken);
  return () => { receiving.delete(linkToken); };
}

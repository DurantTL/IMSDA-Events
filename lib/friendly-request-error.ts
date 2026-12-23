/**
 * Plain words for a request that failed (G1, B10). A dropped connection makes `fetch` throw a TypeError whose text is the
 * browser's own ("Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource"), which is no use to a
 * person. Any other error keeps its own message (the server's plain words), or `fallback` when it has none.
 */
export const OFFLINE_REQUEST_MESSAGE = "We couldn't reach the server. Check your connection and try again.";

export function friendlyRequestError(error: unknown, fallback: string): string {
  if (error instanceof TypeError) return OFFLINE_REQUEST_MESSAGE;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

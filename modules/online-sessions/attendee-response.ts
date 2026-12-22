import "server-only";

import { logError } from "@/lib/logger";
import { SecretBoxError } from "@/lib/secret-box";
import type { LinkAccess } from "@/modules/online-sessions/access";

/** Responses for the two attendee routes. A link travels only in the authorized 200, and nothing may cache or refer it. */
export const attendeeLinkHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export function attendeeLinkJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: attendeeLinkHeaders });
}

export function linkAccessResponse(access: LinkAccess) {
  if (access.kind === "ok") return attendeeLinkJson({ url: access.url });
  if (access.kind === "not-open") return attendeeLinkJson({ error: "NOT_OPEN", message: access.message }, 409);
  return attendeeLinkJson({ error: "SESSION_UNAVAILABLE", message: "This session link is unavailable." }, 404);
}

export function linkFailureResponse(error: unknown) {
  if (error instanceof SyntaxError || (error as { name?: string })?.name === "ZodError") {
    return attendeeLinkJson({ error: "INVALID_REQUEST", message: "Choose a session link." }, 400);
  }
  logError("Online session link request failed.", error);
  if (error instanceof SecretBoxError) {
    return attendeeLinkJson({ error: "TEMPORARILY_UNAVAILABLE", message: "This link is temporarily unavailable. Try again in a few minutes." }, 503);
  }
  return attendeeLinkJson({ error: "LINK_REQUEST_FAILED", message: "The link could not be opened. Try again." }, 500);
}

import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { SecretBoxError } from "@/lib/secret-box";
import { AccessDeniedError } from "@/modules/access/authorization";
import { OnlineSessionError } from "@/modules/online-sessions/errors";

const noStore = { "Cache-Control": "private, no-store" };
export const jsonNoStore = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

export const LINKS_UNAVAILABLE_MESSAGE = "Saved links can't be read or written right now because the personal-data key is unavailable. Try again in a few minutes.";

/** One answer for every staff online session route: a refusal says only that, and never repeats a link. */
export function onlineSessionApiError(error: unknown) {
  if (error instanceof z.ZodError) return jsonNoStore({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Review what you entered." }, 400);
  if (error instanceof SyntaxError) return jsonNoStore({ error: "INVALID_JSON", message: "The request is not valid JSON." }, 400);
  if (error instanceof AccessDeniedError) return jsonNoStore({ error: error.code, message: error.message }, error.status);
  if (error instanceof OnlineSessionError) {
    const status = error.code === "NOT_FOUND" ? 404 : error.code === "MODULE_OFF" ? 409 : 400;
    return jsonNoStore({ error: error.code, message: error.message }, status);
  }
  if (error instanceof SecretBoxError) {
    logError("Online session link could not be sealed or opened", error);
    return jsonNoStore({ error: "LINKS_UNAVAILABLE", message: LINKS_UNAVAILABLE_MESSAGE }, 503);
  }
  logError("Online sessions request failed", error);
  return jsonNoStore({ error: "ONLINE_SESSIONS_REQUEST_FAILED", message: "The request could not be completed." }, 500);
}

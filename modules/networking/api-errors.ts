import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { AccessDeniedError } from "@/modules/access/authorization";
import { NetworkingError } from "@/modules/networking/errors";

const noStore = { "Cache-Control": "private, no-store, max-age=0" };
export const jsonNoStore = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

const statuses = { UNAVAILABLE: 404, NOT_FOUND: 404, NOT_ELIGIBLE: 403, CONFLICT: 409, INVALID: 400, LIMIT: 429 } as const;

export function networkingApiError(error: unknown) {
  if (error instanceof z.ZodError) return jsonNoStore({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Review what you entered.", issues: error.issues.map((issue) => ({ field: String(issue.path[0] ?? ""), message: issue.message })) }, 400);
  if (error instanceof SyntaxError) return jsonNoStore({ error: "INVALID_JSON", message: "The request is not valid JSON." }, 400);
  if (error instanceof AccessDeniedError) return jsonNoStore({ error: error.code, message: error.message }, error.status);
  if (error instanceof NetworkingError) return jsonNoStore({ error: error.code, message: error.message, ...(error.field ? { issues: [{ field: error.field, message: error.message }] } : {}) }, statuses[error.code]);
  // Never the error itself: it could carry a name or a report's words.
  logError("Networking request failed", new Error(error instanceof Error ? error.name : "UnknownError"));
  return jsonNoStore({ error: "NETWORKING_REQUEST_FAILED", message: "The request could not be completed." }, 500);
}

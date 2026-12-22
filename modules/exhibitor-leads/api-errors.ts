import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { AccessDeniedError } from "@/modules/access/authorization";
import { ExhibitorError } from "@/modules/exhibitor-leads/errors";

const noStore = { "Cache-Control": "private, no-store, max-age=0" };
export const jsonNoStore = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

const statuses = { UNAVAILABLE: 404, NOT_FOUND: 404, NOT_ELIGIBLE: 403, INVALID: 400, CONFLICT: 409 } as const;

export function exhibitorApiError(error: unknown) {
  if (error instanceof z.ZodError) return jsonNoStore({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Review what you entered.", issues: error.issues.map((issue) => ({ field: String(issue.path[0] ?? ""), message: issue.message })) }, 400);
  if (error instanceof SyntaxError) return jsonNoStore({ error: "INVALID_JSON", message: "The request is not valid JSON." }, 400);
  if (error instanceof AccessDeniedError) return jsonNoStore({ error: error.code, message: error.message }, error.status);
  if (error instanceof ExhibitorError) return jsonNoStore({ error: error.code, message: error.message }, statuses[error.code]);
  // Never the error itself: it could carry a name, an email or a note.
  logError("Exhibitor lead request failed", new Error(error instanceof Error ? error.name : "UnknownError"));
  return jsonNoStore({ error: "EXHIBITOR_REQUEST_FAILED", message: "The request could not be completed." }, 500);
}

import { ZodError } from "zod";
import { logError } from "@/lib/logger";
import { AccessDeniedError } from "@/modules/access/authorization";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";

const headers = { "Cache-Control": "private, no-store" };

export class DraftBodyError extends Error {}

export async function readDraftJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DraftBodyError("Send a JSON request body.");
  }
}

/** Route answers for the block builder (#2190). Never echoes the request body or stored text. */
export function draftApiError(error: unknown, action: string) {
  if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status, headers });
  if (error instanceof ZodError) {
    return Response.json({ error: "INVALID_DRAFT", message: error.issues[0]?.message ?? "Check the draft and try again.", path: error.issues[0]?.path }, { status: 400, headers });
  }
  if (error instanceof DraftBodyError) return Response.json({ error: "INVALID_JSON_BODY", message: error.message }, { status: 400, headers });
  if (error instanceof MessageDraftError) {
    const status = error.code === "NOT_FOUND" ? 404 : error.code === "STALE" || error.code === "ALREADY_SENT" || error.code === "RECIPIENTS_CHANGED" || error.code === "REQUEST_CONFLICT" ? 409 : error.code === "TEST_LIMIT" ? 429 : error.code === "EMAIL_NOT_CONFIGURED" ? 503 : 422;
    return Response.json({ error: error.code, message: error.message, ...(error.recipientCount !== undefined ? { recipientCount: error.recipientCount } : {}) }, { status, headers });
  }
  logError(`${action} failed.`, error);
  return Response.json({ error: "INTERNAL_ERROR", message: `${action} did not work. Try again.` }, { status: 500, headers });
}

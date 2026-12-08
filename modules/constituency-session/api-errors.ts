import { z } from "zod";
import { logError } from "@/lib/logger";
import { isSerializationFailure } from "@/lib/prisma-errors";
import { AccessDeniedError } from "@/modules/access/authorization";
import { ConstituencyError } from "@/modules/constituency-session/access";

const noStore = { "Cache-Control": "no-store" };

/** One import is a whole CSV; every other request is one delegate's fields. */
export const IMPORT_BODY_MAX_BYTES = 1024 * 1024;
export const FORM_BODY_MAX_BYTES = 16 * 1024;

/**
 * The request body as JSON, read in chunks and counted as it arrives so an oversize body is cancelled part way. Call it after
 * the permission check, never before.
 */
export async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) throw new ConstituencyError("That request is too large.", "REQUEST_TOO_LARGE", 413);
  const reader = request.body?.getReader();
  if (!reader) return JSON.parse("");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ConstituencyError("That request is too large.", "REQUEST_TOO_LARGE", 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function firstIssuePerField(error: z.ZodError): Array<{ field: string; message: string }> {
  const seen = new Set<string>();
  const problems: Array<{ field: string; message: string }> = [];
  for (const issue of error.issues) {
    const field = issue.path.join(".");
    if (!field || seen.has(field)) continue;
    seen.add(field);
    problems.push({ field, message: issue.message });
  }
  return problems;
}

/** The JSON every constituency route answers a failure with. It never echoes the request body: that holds names and emails. */
export function constituencyApiError(error: unknown, action: string) {
  if (error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStore });
  }
  if (error instanceof ConstituencyError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStore });
  }
  if (error instanceof z.ZodError) {
    return Response.json(
      {
        error: "INVALID_REQUEST",
        message: error.issues[0]?.message ?? "Review the details and try again.",
        field: error.issues[0]?.path.join(".") ?? null,
        // Every problem at once, one per field. The messages are fixed words and never repeat what was typed.
        problems: firstIssuePerField(error),
      },
      { status: 400, headers: noStore },
    );
  }
  if (error instanceof SyntaxError) {
    return Response.json({ error: "INVALID_JSON", message: "The request is not valid JSON." }, { status: 400, headers: noStore });
  }
  if (isSerializationFailure(error)) {
    return Response.json({ error: "BUSY", message: "Another change landed at the same time. Nothing was saved. Try again." }, { status: 409, headers: noStore });
  }
  logError(`${action} failed`, error);
  return Response.json({ error: "REQUEST_FAILED", message: `${action} could not be completed.` }, { status: 500, headers: noStore });
}

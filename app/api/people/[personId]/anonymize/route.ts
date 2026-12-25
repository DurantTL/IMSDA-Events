import { z } from "zod";
import { AccessDeniedError } from "@/modules/access/authorization";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requirePersonAnonymizationPermission } from "@/modules/people/anonymization-access";
import { AnonymizationScreenError, PersonAnonymizationError, anonymizePersonFromScreen } from "@/modules/people/anonymization-staff";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

const inputSchema = z.object({
  reason: z.string().trim().min(5, "A reason of at least 5 characters is required."),
  confirmation: z.string(),
});

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache" };

function json(body: unknown, init?: ResponseInit) {
  return Response.json(body, { ...init, headers: { ...privateHeaders, ...init?.headers } });
}

/** Anonymizes one person after an approved deletion request (#1519). System administrators only; it cannot be undone. */
async function postHandler(request: Request, context: { params: Promise<{ personId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requirePersonAnonymizationPermission();
    const { personId } = await context.params;
    const body: unknown = await request.json().catch(() => undefined);
    if (body === undefined) return json({ error: "INVALID_REQUEST", message: "Review the request and try again." }, { status: 400 });
    const input = inputSchema.parse(body);
    const result = await anonymizePersonFromScreen({ actorUserId: actor.id, personId, ...input });
    return json({ personId: result.personId, alreadyAnonymized: result.alreadyAnonymized, formFiles: result.formFiles, records: result.records, mergedRecords: result.mergedRecords });
  } catch (error) {
    if (error instanceof AccessDeniedError) return json({ error: error.code, message: error.message }, { status: error.status });
    if (error instanceof z.ZodError) {
      return json({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Review the request and try again." }, { status: 400 });
    }
    if (error instanceof AnonymizationScreenError) {
      return json({ error: error.code, message: error.message }, { status: error.code === "NOT_FOUND" ? 404 : 400 });
    }
    if (error instanceof PersonAnonymizationError) {
      const status = error.code === "NOT_FOUND" ? 404 : error.code === "APPROVER_NOT_ALLOWED" ? 403 : error.code === "SIGNUP_BEING_DECIDED" ? 409 : 400;
      return json({ error: error.code, message: error.message }, { status });
    }
    logError("Anonymizing a person failed", error);
    return json({ error: "REQUEST_FAILED", message: "The person was not anonymized. Try again." }, { status: 500 });
  }
}

export const POST = withRequestContext(postHandler);

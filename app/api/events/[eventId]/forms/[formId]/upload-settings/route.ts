import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { listFormUploadSettings, saveFormUploadFieldSetting } from "@/modules/form-uploads/repository";
import { formUploadApiError, requireFormSettingsAccess } from "@/modules/form-uploads/route-support";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventId: string; formId: string }> };

const bodySchema = z.object({
  fieldKey: z.string().trim().min(1).max(100),
  fieldLabel: z.string().trim().min(1).max(200),
  enabled: z.boolean(),
  purpose: z.string().max(60),
  retentionRule: z.string().max(40),
  authorizedRoles: z.array(z.string().max(40)).max(10),
  allowedTypes: z.array(z.string().max(60)).max(10),
  maxBytes: z.number().int(),
}).strict();

/**
 * Turns file uploads on or off for one form field, with its purpose, size and type limits and the roles that may open the
 * files (#151). Event staff with form access only. A health purpose is refused and nothing is saved.
 */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, formId } = await context.params;
    const access = await requireFormSettingsAccess(eventId);
    const body = await readJsonWithLimit(request).catch(() => undefined);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "INVALID_REQUEST", message: "Check the upload settings and try again." }, { status: 422 });
    }
    const saved = await saveFormUploadFieldSetting({ ...parsed.data, eventId, registrationFormId: formId }, access.user.id);
    return Response.json({ fieldKey: saved.fieldKey, enabled: saved.enabled, purpose: saved.purpose, maxBytes: saved.maxBytes });
  } catch (error) {
    return formUploadApiError(error, "Saving the upload settings");
  }
}

/** The form's saved upload settings, for the form builder. Event staff with form access only. */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { eventId, formId } = await context.params;
    await requireFormSettingsAccess(eventId);
    return Response.json({ settings: await listFormUploadSettings(eventId, formId) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return formUploadApiError(error, "Loading the upload settings");
  }
}

export const GET = withRequestContext(getHandler);
export const PUT = withRequestContext(putHandler);

import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { deleteRegistrationForm, getRegistrationFormDeletionBlocker } from "@/modules/forms/form-deletion";
import { FormOperationError } from "@/modules/forms/repository";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string; formId: string }> };

function apiError(error: unknown) {
  if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
  if (error instanceof FormOperationError) return Response.json({ error: error.code, message: error.message }, { status: error.code === "FORM_NOT_FOUND" ? 404 : 409 });
  logError("Registration form deletion request failed", error);
  return Response.json({ error: "FORM_DELETION_FAILED", message: "The registration form could not be deleted." }, { status: 500 });
}

async function getHandler(_request: Request, context: Context) {
  try {
    const { eventId, formId } = await context.params;
    await requirePermission(await getCurrentSession(), eventId, "MANAGE_FORMS", findActiveMembership);
    return Response.json({ blockedReason: await getRegistrationFormDeletionBlocker(eventId, formId) });
  } catch (error) { return apiError(error); }
}

async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, formId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "MANAGE_FORMS", findActiveMembership);
    await deleteRegistrationForm(eventId, formId, access.user.id);
    return Response.json({ deleted: true });
  } catch (error) { return apiError(error); }
}

export const GET = withRequestContext(getHandler);
export const DELETE = withRequestContext(deleteHandler);

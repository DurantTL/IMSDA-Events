import "server-only";

import { AccessDeniedError, requireEventMembership, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { findActiveMembership } from "@/modules/events/repository";
import { logError } from "@/lib/logger";
import { FormUploadError, type FormUploadActor } from "@/modules/form-uploads/policy";

/** The signed-in person and their role on the event, for opening form files. Anyone without an active assignment is refused. */
export async function formUploadActor(eventId: string): Promise<FormUploadActor> {
  const { user, membership } = await requireEventMembership(await getCurrentSession(), eventId, findActiveMembership);
  return { userId: user.id, globalRole: user.globalRole ?? null, eventRole: membership?.role ?? null };
}

export async function requireFormSettingsAccess(eventId: string) {
  return requirePermission(await getCurrentSession(), eventId, "MANAGE_FORMS", findActiveMembership);
}

const statusByCode: Partial<Record<FormUploadError["code"], number>> = {
  UPLOAD_NOT_FOUND: 404,
  FIELD_NOT_FOUND: 404,
  ACCESS_DENIED: 403,
  ACCESS_EXPIRED: 410,
  ACCESS_INVALID: 403,
};

export function formUploadApiError(error: unknown, operation: string) {
  const noStore = { "Cache-Control": "private, no-store" };
  if (error instanceof FormUploadError) {
    return Response.json({ error: error.code, message: error.message }, { status: statusByCode[error.code] ?? 422, headers: noStore });
  }
  if (error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStore });
  }
  logError(`${operation} failed`, error);
  return Response.json({ error: "FORM_UPLOAD_FAILED", message: `${operation} could not be completed.` }, { status: 500, headers: noStore });
}

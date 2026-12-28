import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { AccessDeniedError, effectivePermissions, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { AttendeeGroupError, requireAttendeeGroupsOn } from "@/modules/attendee-groups/repository";
import { findActiveMembership } from "@/modules/events/repository";

const noStore = { "Cache-Control": "private, no-store" };
export const jsonNoStore = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

/**
 * The gate every attendee group route passes: the registration permission on this event, then the module being on. The
 * permission is checked first, so only staff who may use it learn whether it is on. Writes to an archived event are
 * refused before this by `withRequestContext` (#159).
 */
export async function requireAttendeeGroupsAccess(eventId: string) {
  const access = await requirePermission(await getCurrentSession(), eventId, "MANAGE_REGISTRATION", findActiveMembership);
  await requireAttendeeGroupsOn(eventId);
  // CONFIGURE_EVENT (event administrators) is what overriding or removing keep-apart needs, above ordinary assignment.
  const held = effectivePermissions(access.user, access.membership);
  // VIEW_REPORTS is what downloading lodging information needs on the lodging pages.
  return { ...access, canConfigure: held.includes("CONFIGURE_EVENT"), canExportRooms: held.includes("VIEW_REPORTS") };
}

export function attendeeGroupsApiError(error: unknown) {
  if (error instanceof z.ZodError) return jsonNoStore({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Review what you entered." }, 400);
  if (error instanceof SyntaxError) return jsonNoStore({ error: "INVALID_JSON", message: "The request is not valid JSON." }, 400);
  if (error instanceof AccessDeniedError) return jsonNoStore({ error: error.code, message: error.message }, error.status);
  if (error instanceof AttendeeGroupError) {
    return jsonNoStore({ error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) }, error.code === "NOT_FOUND" ? 404 : error.code === "FORBIDDEN" ? 403 : 409);
  }
  logError("Attendee groups request failed", error);
  return jsonNoStore({ error: "ATTENDEE_GROUPS_REQUEST_FAILED", message: "The request could not be completed." }, 500);
}

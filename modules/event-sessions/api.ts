import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { AccessDeniedError, effectivePermissions, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { EventSessionError, requireEventSessionsOn } from "@/modules/event-sessions/repository";
import { findActiveMembership } from "@/modules/events/repository";

const noStore = { "Cache-Control": "private, no-store" };
export const jsonNoStore = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

/**
 * The gate every session schedule route passes: the registration permission on this event, then the module being on.
 * Writes to an archived event are refused before this by `withRequestContext` (#159).
 */
export async function requireEventSessionsAccess(eventId: string) {
  const access = await requirePermission(await getCurrentSession(), eventId, "MANAGE_REGISTRATION", findActiveMembership);
  await requireEventSessionsOn(eventId);
  return access;
}

/** A session fee is a price (#2428): changing it takes what changing event prices takes, the form permission. */
export function mayChangeSessionFees(access: Awaited<ReturnType<typeof requireEventSessionsAccess>>) {
  return effectivePermissions(access.user, access.membership).includes("MANAGE_FORMS");
}

/** Opening or closing sign-up to registrants is event configuration, so it needs that permission as well. */
export async function requireSignupSettingAccess(eventId: string) {
  const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
  await requireEventSessionsOn(eventId);
  return access;
}

export function eventSessionsApiError(error: unknown) {
  if (error instanceof z.ZodError) return jsonNoStore({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Review what you entered." }, 400);
  if (error instanceof SyntaxError) return jsonNoStore({ error: "INVALID_JSON", message: "The request is not valid JSON." }, 400);
  if (error instanceof AccessDeniedError) return jsonNoStore({ error: error.code, message: error.message }, error.status);
  if (error instanceof EventSessionError) {
    const status = error.code === "NOT_FOUND" ? 404 : error.code === "FEE_NOT_ALLOWED" ? 403 : error.code === "INVALID_TIME" || error.code === "UNKNOWN_TYPE" ? 400 : 409;
    return jsonNoStore({ error: error.code, message: error.message }, status);
  }
  logError("Session schedule request failed", error);
  return jsonNoStore({ error: "EVENT_SESSIONS_REQUEST_FAILED", message: "The request could not be completed." }, 500);
}

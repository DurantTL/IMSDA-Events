import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { CampStoreError, requireCampStoreOn } from "@/modules/camp-store/repository";
import { findActiveMembership } from "@/modules/events/repository";

const noStore = { "Cache-Control": "private, no-store" };
export const jsonNoStore = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

/**
 * The gate every camp store route passes: CONFIGURE_EVENT on this event (what merchandise needs), for reading and writing,
 * and then the module being on. The permission is checked first, so only staff who may use it learn whether it is on.
 */
export async function requireCampStoreAccess(eventId: string) {
  const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
  await requireCampStoreOn(eventId);
  return access;
}

export function campStoreApiError(error: unknown) {
  if (error instanceof z.ZodError) return jsonNoStore({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "Review what you entered." }, 400);
  if (error instanceof SyntaxError) return jsonNoStore({ error: "INVALID_JSON", message: "The request is not valid JSON." }, 400);
  if (error instanceof AccessDeniedError) return jsonNoStore({ error: error.code, message: error.message }, error.status);
  if (error instanceof CampStoreError) return jsonNoStore({ error: error.code, message: error.message }, error.code === "NOT_FOUND" ? 404 : 409);
  logError("Camp store request failed", error);
  return jsonNoStore({ error: "CAMP_STORE_REQUEST_FAILED", message: "The request could not be completed." }, 500);
}

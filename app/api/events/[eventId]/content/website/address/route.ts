import { z } from "zod";
import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { eventSiteAddressInputSchema } from "@/modules/events/event-site-address";
import { EventSiteAddressError, setEventSiteAddress } from "@/modules/events/event-site-repository";
import { findActiveMembership } from "@/modules/events/repository";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventId: string }> };

/** An event website's own address name (#2330). System administrators only: it needs server and DNS setup. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    if (access.user.globalRole !== "SYSTEM_ADMIN") {
      throw new AccessDeniedError("Only a system administrator can set an event website's address.", 403, "PERMISSION_DENIED");
    }
    const input = eventSiteAddressInputSchema.parse(await request.json());
    return Response.json(await setEventSiteAddress(eventId, input, access.user.id));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json({ error: "INVALID_ADDRESS", message: error.issues[0]?.message ?? "Review the address name." }, { status: 400 });
    }
    if (error instanceof SyntaxError) {
      return Response.json({ error: "INVALID_JSON", message: "The request is not valid JSON." }, { status: 400 });
    }
    if (error instanceof AccessDeniedError) {
      return Response.json({ error: error.code, message: error.message }, { status: error.status });
    }
    if (error instanceof EventSiteAddressError) {
      const status = error.code === "EVENT_NOT_FOUND" ? 404 : error.code === "ADDRESS_TAKEN" || error.code === "ADDRESS_HELD_BY_ARCHIVED" ? 409 : 400;
      return Response.json({ error: error.code, message: error.message }, { status });
    }
    logError("Saving the event website address failed", error);
    return Response.json({ error: "EVENT_ADDRESS_FAILED", message: "The address could not be saved." }, { status: 500 });
  }
}

export const PUT = withRequestContext(putHandler);

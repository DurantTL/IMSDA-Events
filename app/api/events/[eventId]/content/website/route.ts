import { z } from "zod";
import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { eventWebsiteInputSchema } from "@/modules/events/website";
import { EventWebsiteError, saveEventWebsiteSettings } from "@/modules/events/website-repository";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventId: string }> };

async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    // The same permission as the event page content (#2288).
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    const input = eventWebsiteInputSchema.parse(await request.json());
    return Response.json(await saveEventWebsiteSettings(eventId, input, access.user.id));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json(
        {
          error: "INVALID_EVENT_WEBSITE",
          message: error.issues[0]?.message ?? "Review the menu and try again.",
          issues: error.issues.map((issue) => ({ path: issue.path, message: issue.message })),
        },
        { status: 400 },
      );
    }
    if (error instanceof SyntaxError) {
      return Response.json({ error: "INVALID_JSON", message: "The request is not valid JSON." }, { status: 400 });
    }
    if (error instanceof AccessDeniedError) {
      return Response.json({ error: error.code, message: error.message }, { status: error.status });
    }
    if (error instanceof EventWebsiteError) {
      return Response.json(
        { error: "INVALID_EVENT_WEBSITE", message: error.message, issues: [{ path: ["menu", error.itemIndex, "value"], message: error.message }] },
        { status: 400 },
      );
    }
    logError("Saving the event website failed", error);
    return Response.json({ error: "EVENT_WEBSITE_FAILED", message: "The event website could not be saved." }, { status: 500 });
  }
}

export const PUT = withRequestContext(putHandler);

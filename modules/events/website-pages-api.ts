import { z } from "zod";
import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { EventContentError } from "@/modules/events/content-repository";
import { EventWebsitePageError } from "@/modules/events/website-pages-repository";
import { logError } from "@/lib/logger";

/** The shared parts of the extra page routes (#2312). The same permission as the event page content. */
export async function authorizeEventPages(request: Request | null, eventId: string) {
  if (request) {
    const originError = rejectCrossOriginRequest(request);
    if (originError) return { refused: originError, access: null };
  }
  const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
  return { refused: null, access };
}

export function eventPagesApiError(error: unknown, operation: string) {
  if (error instanceof z.ZodError) {
    return Response.json(
      {
        error: "INVALID_EVENT_PAGE",
        message: error.issues[0]?.message ?? "Review the page and try again.",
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
  if (error instanceof EventWebsitePageError) {
    const status = error.code === "PAGE_NOT_FOUND" ? 404 : error.code === "CUSTOM_HTML_FORBIDDEN" ? 403 : error.code === "PAGE_ORDER_STALE" ? 409 : 400;
    return Response.json(
      { error: error.code, message: error.message, ...(error.field ? { issues: [{ path: [error.field], message: error.message }] } : {}) },
      { status },
    );
  }
  if (error instanceof EventContentError) {
    const status = error.code === "CUSTOM_HTML_FORBIDDEN" ? 403 : error.code === "PAGE_NOT_FOUND" ? 404 : 400;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  logError(`${operation} failed`, error);
  return Response.json({ error: "EVENT_PAGE_FAILED", message: `${operation} could not be completed.` }, { status: 500 });
}

import { withRequestContext } from "@/lib/request-context";
import { eventWebsitePageUpdateSchema } from "@/modules/events/website-pages";
import { authorizeEventPages, eventPagesApiError } from "@/modules/events/website-pages-api";
import {
  listEventWebsitePages,
  removeEventWebsitePage,
  updateEventWebsitePage,
} from "@/modules/events/website-pages-repository";

type RouteContext = { params: Promise<{ eventId: string; pageId: string }> };

async function patchHandler(request: Request, context: RouteContext) {
  try {
    const { eventId, pageId } = await context.params;
    const { refused, access } = await authorizeEventPages(request, eventId);
    if (refused) return refused;
    const input = eventWebsitePageUpdateSchema.parse(await request.json());
    const page = await updateEventWebsitePage(eventId, pageId, input, access.user.id);
    return Response.json({ page, pages: await listEventWebsitePages(eventId) });
  } catch (error) {
    return eventPagesApiError(error, "Saving the page");
  }
}

async function deleteHandler(request: Request, context: RouteContext) {
  try {
    const { eventId, pageId } = await context.params;
    const { refused, access } = await authorizeEventPages(request, eventId);
    if (refused) return refused;
    const pages = await removeEventWebsitePage(eventId, pageId, access.user.id, {
      isSystemAdmin: access.user.globalRole === "SYSTEM_ADMIN",
    });
    return Response.json({ pages });
  } catch (error) {
    return eventPagesApiError(error, "Removing the page");
  }
}

export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);

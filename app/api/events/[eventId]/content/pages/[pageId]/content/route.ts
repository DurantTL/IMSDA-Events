import { withRequestContext } from "@/lib/request-context";
import { sanitizedHtmlBySection } from "@/modules/events/content-html";
import { listEventContentSections, replaceEventContent } from "@/modules/events/content-repository";
import { eventContentInputSchema } from "@/modules/events/content-schemas";
import { authorizeEventPages, eventPagesApiError } from "@/modules/events/website-pages-api";
import { findEventWebsitePage, EventWebsitePageError } from "@/modules/events/website-pages-repository";

type RouteContext = { params: Promise<{ eventId: string; pageId: string }> };

async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { eventId, pageId } = await context.params;
    await authorizeEventPages(null, eventId);
    if (!await findEventWebsitePage(eventId, pageId)) {
      throw new EventWebsitePageError("PAGE_NOT_FOUND", "That page is no longer on the event website.");
    }
    return Response.json({ sections: await listEventContentSections(eventId, pageId) });
  } catch (error) {
    return eventPagesApiError(error, "Loading the page content");
  }
}

async function putHandler(request: Request, context: RouteContext) {
  try {
    const { eventId, pageId } = await context.params;
    const { refused, access } = await authorizeEventPages(request, eventId);
    if (refused) return refused;
    const input = eventContentInputSchema.parse(await request.json());
    const sections = await replaceEventContent(eventId, input, access.user.id, {
      isSystemAdmin: access.user.globalRole === "SYSTEM_ADMIN",
      pageId,
    });
    return Response.json({ sections, sanitizedHtml: sanitizedHtmlBySection(sections) });
  } catch (error) {
    return eventPagesApiError(error, "Saving the page content");
  }
}

export const GET = withRequestContext(getHandler);
export const PUT = withRequestContext(putHandler);

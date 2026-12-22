import { withRequestContext } from "@/lib/request-context";
import { eventWebsitePageCreateSchema } from "@/modules/events/website-pages";
import { authorizeEventPages, eventPagesApiError } from "@/modules/events/website-pages-api";
import { createEventWebsitePage, listEventWebsitePages } from "@/modules/events/website-pages-repository";

type RouteContext = { params: Promise<{ eventId: string }> };

async function postHandler(request: Request, context: RouteContext) {
  try {
    const { eventId } = await context.params;
    const { refused, access } = await authorizeEventPages(request, eventId);
    if (refused) return refused;
    const input = eventWebsitePageCreateSchema.parse(await request.json());
    const page = await createEventWebsitePage(eventId, input, access.user.id);
    return Response.json({ page, pages: await listEventWebsitePages(eventId) }, { status: 201 });
  } catch (error) {
    return eventPagesApiError(error, "Adding the page");
  }
}

export const POST = withRequestContext(postHandler);

import { withRequestContext } from "@/lib/request-context";
import { eventWebsitePageOrderSchema } from "@/modules/events/website-pages";
import { authorizeEventPages, eventPagesApiError } from "@/modules/events/website-pages-api";
import { reorderEventWebsitePages } from "@/modules/events/website-pages-repository";

type RouteContext = { params: Promise<{ eventId: string }> };

async function putHandler(request: Request, context: RouteContext) {
  try {
    const { eventId } = await context.params;
    const { refused, access } = await authorizeEventPages(request, eventId);
    if (refused) return refused;
    const { pageIds } = eventWebsitePageOrderSchema.parse(await request.json());
    return Response.json({ pages: await reorderEventWebsitePages(eventId, pageIds, access.user.id) });
  } catch (error) {
    return eventPagesApiError(error, "Reordering the pages");
  }
}

export const PUT = withRequestContext(putHandler);

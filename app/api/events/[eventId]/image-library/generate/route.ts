import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { authorizeImageLibrary } from "@/modules/events/image-library-http";
import { generateHeaderOptions, getHeaderGeneratorStatus } from "@/modules/image-generation/header-images";
import { headerImageApiError } from "@/modules/image-generation/http";
import { withRequestContext } from "@/lib/request-context";

/** Several pictures in one request can take a minute or two. */
export const maxDuration = 150;

type RouteContext = { params: Promise<{ eventId: string }> };

/** Whether the "Generate header image" button shows, and the month's counter. Event editors only; never returns the key. */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { eventId } = await context.params;
    await authorizeImageLibrary(eventId);
    return Response.json({ status: await getHeaderGeneratorStatus() });
  } catch (error) {
    return headerImageApiError(error, "Checking the header image generator");
  }
}

async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await authorizeImageLibrary(eventId);
    const body = (await request.json().catch(() => null)) as { description?: unknown; preset?: unknown; count?: unknown } | null;
    const result = await generateHeaderOptions({
      eventId,
      actorUserId: access.user.id,
      description: body?.description,
      preset: body?.preset,
      count: body?.count,
    });
    return Response.json(result);
  } catch (error) {
    return headerImageApiError(error, "Making header images");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);

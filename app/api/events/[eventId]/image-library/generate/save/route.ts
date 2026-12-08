import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { authorizeImageLibrary } from "@/modules/events/image-library-http";
import { saveChosenHeaderImage } from "@/modules/image-generation/header-images";
import { headerImageApiError } from "@/modules/image-generation/http";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventId: string }> };

/** Saves the one chosen option to the shared library. The other options are never stored. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await authorizeImageLibrary(eventId);
    const declared = Number(request.headers.get("content-length"));
    if (!Number.isFinite(declared) || declared <= 0 || declared > 10 * 1024 * 1024) {
      return Response.json({ error: "INVALID_IMAGE", message: "That picture could not be read. Make the options again." }, { status: 413 });
    }
    const body = (await request.json().catch(() => null)) as { description?: unknown; preset?: unknown; imageBase64?: unknown } | null;
    const saved = await saveChosenHeaderImage({
      eventId,
      actorUserId: access.user.id,
      description: body?.description,
      preset: body?.preset,
      imageBase64: body?.imageBase64,
    });
    return Response.json(saved, { status: saved.created ? 201 : 200 });
  } catch (error) {
    return headerImageApiError(error, "Saving the header image");
  }
}

export const POST = withRequestContext(postHandler);

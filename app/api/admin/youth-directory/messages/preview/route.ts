import { withRequestContext } from "@/lib/request-context";
import { handleYouthMessageRequest } from "@/modules/youth-directory/messages-api";
import { youthMessagePreviewSchema } from "@/modules/youth-directory/messages-domain";
import { previewYouthMessage } from "@/modules/youth-directory/messages";

/**
 * The Youth Admin asks how many families a message to a directory group would reach (#1685). The answer is counts and the
 * words as they will be sent; no address or name leaves the server. For system administrators and active Youth Admins
 * only, checked on every request. Nothing is written or sent.
 */
async function postHandler(request: Request) {
  return handleYouthMessageRequest(request, "preview", "Previewing a youth director message", (body) => youthMessagePreviewSchema.parse(body), async (viewer, input) => {
    const preview = await previewYouthMessage(viewer, input);
    return Response.json({ preview }, { headers: { "Cache-Control": "no-store" } });
  });
}

export const POST = withRequestContext(postHandler);

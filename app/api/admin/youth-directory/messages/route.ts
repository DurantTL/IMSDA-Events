import { withRequestContext } from "@/lib/request-context";
import { handleYouthMessageRequest } from "@/modules/youth-directory/messages-api";
import { youthMessageSendSchema } from "@/modules/youth-directory/messages-domain";
import { sendYouthMessage } from "@/modules/youth-directory/messages";

/**
 * The Youth Admin presses Send on a youth director message (#1685). It reaches only families whose stored answer is
 * "agreed" at this moment, queued on the ordinary outbox so address suppression and announcement opt-outs apply at
 * delivery. Access is checked again here on every request, and each send is audited with ids and counts only. A repeat of the same request id
 * returns the first result. Nothing is ever sent without this request: no schedule, no automatic send.
 */
async function postHandler(request: Request) {
  return handleYouthMessageRequest(request, "send", "Sending a youth director message", (body) => youthMessageSendSchema.parse(body), async (viewer, input) => {
    const result = await sendYouthMessage(viewer, input);
    return Response.json({ result }, { status: result.replayed ? 200 : 201, headers: { "Cache-Control": "no-store" } });
  });
}

export const POST = withRequestContext(postHandler);

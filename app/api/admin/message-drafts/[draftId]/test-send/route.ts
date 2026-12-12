import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireBlockBuilderAccess } from "@/modules/content-blocks/access";
import { draftApiError } from "@/modules/content-blocks/draft-api-errors";
import { sendDraftTest } from "@/modules/content-blocks/draft-test-send";
import { withRequestContext } from "@/lib/request-context";

/**
 * Sends the saved draft to the signed-in staff member's own address (#2190). The request names no address and has no
 * body: the recipient is always the account that is signed in. There is no route here that sends to anyone else.
 */
async function postHandler(request: Request, context: { params: Promise<{ draftId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireBlockBuilderAccess();
    const { draftId } = await context.params;
    await sendDraftTest(actor, draftId);
    return Response.json({ ok: true, sentTo: actor.email }, { status: 202, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Sending the test");
  }
}

export const POST = withRequestContext(postHandler);

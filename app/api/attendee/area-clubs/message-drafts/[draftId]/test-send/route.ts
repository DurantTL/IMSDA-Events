import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireAreaDraftAccess } from "@/modules/club-messages/area-draft-access";
import { draftApiError } from "@/modules/content-blocks/draft-api-errors";
import { sendScopedDraftTest } from "@/modules/content-blocks/draft-test-send";
import { withRequestContext } from "@/lib/request-context";

/**
 * Sends one of the coordinator's saved drafts to their own address (#2248). No body and no address in the request: the
 * recipient is the account that is signed in. There is no route here that sends to a club's people except the confirmed send.
 */
async function postHandler(request: Request, context: { params: Promise<{ draftId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { scope, tester } = await requireAreaDraftAccess();
    const { draftId } = await context.params;
    await sendScopedDraftTest(scope, tester, draftId);
    return Response.json({ ok: true, sentTo: tester.email }, { status: 202, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Sending the test");
  }
}

export const POST = withRequestContext(postHandler);

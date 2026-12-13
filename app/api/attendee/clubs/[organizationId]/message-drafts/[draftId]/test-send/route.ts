import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubDraftAccess } from "@/modules/club-messages/draft-access";
import { clubDraftApiError } from "@/modules/club-messages/draft-api-errors";
import { sendScopedDraftTest } from "@/modules/content-blocks/draft-test-send";
import { withRequestContext } from "@/lib/request-context";

/**
 * Sends one of the club's saved drafts to the signed-in leader's own address (#2190). No body and no address in the
 * request: the recipient is the account that is signed in. There is no route here that sends to the club's people.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; draftId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, draftId } = await context.params;
    const { scope, tester } = await requireClubDraftAccess(organizationId);
    await sendScopedDraftTest(scope, tester, draftId);
    return Response.json({ ok: true, sentTo: tester.email }, { status: 202, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return clubDraftApiError(error, "Sending the test");
  }
}

export const POST = withRequestContext(postHandler);

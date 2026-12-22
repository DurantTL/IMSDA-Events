import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { updateFollowUp } from "@/modules/exhibitor-leads/account-repository";
import { exhibitorApiError, jsonNoStore } from "@/modules/exhibitor-leads/api-errors";
import { requireExhibitorAccount } from "@/modules/exhibitor-leads/attendee-route";

/** An exhibitor contact saves the private follow-up status and note on one of their own leads (#87). */
async function patchHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const gate = await requireExhibitorAccount(request, "followUp");
    if (!gate.account) return gate.response;
    await updateFollowUp(gate.account, await request.json());
    return jsonNoStore({ ok: true });
  } catch (error) { return exhibitorApiError(error); }
}

export const PATCH = withRequestContext(patchHandler);

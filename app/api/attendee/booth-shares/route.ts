import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { shareContactCard, withdrawShare } from "@/modules/exhibitor-leads/account-repository";
import { exhibitorApiError, jsonNoStore } from "@/modules/exhibitor-leads/api-errors";
import { requireExhibitorAccount } from "@/modules/exhibitor-leads/attendee-route";

/** A signed-in adult shares (POST) or takes back (DELETE) their own contact card (#87). The booth token travels in the body. */
async function handle(request: Request, operation: "share" | "withdraw", action: typeof shareContactCard) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const gate = await requireExhibitorAccount(request, operation);
    if (!gate.account) return gate.response;
    await action(gate.account, await request.json());
    return jsonNoStore({ ok: true });
  } catch (error) { return exhibitorApiError(error); }
}

export const POST = withRequestContext(async (request: Request) => handle(request, "share", shareContactCard));
export const DELETE = withRequestContext(async (request: Request) => handle(request, "withdraw", withdrawShare));

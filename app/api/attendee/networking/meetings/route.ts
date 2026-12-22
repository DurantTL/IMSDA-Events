import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requestMeeting, respondToMeeting } from "@/modules/networking/account-repository";
import { jsonNoStore, networkingApiError } from "@/modules/networking/api-errors";
import { requireNetworkingAccount } from "@/modules/networking/attendee-route";

/** Ask to meet (POST) or answer and cancel a request (PATCH) (#87). */
async function handle(request: Request, operation: Parameters<typeof requireNetworkingAccount>[1], action: (account: { id: string; verifiedEmail: string }, raw: unknown) => Promise<void>) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const gate = await requireNetworkingAccount(request, operation);
    if (!gate.account) return gate.response;
    await action(gate.account, await request.json());
    return jsonNoStore({ ok: true });
  } catch (error) { return networkingApiError(error); }
}

export const POST = withRequestContext(async (request: Request) => handle(request, "request", requestMeeting));
export const PATCH = withRequestContext(async (request: Request) => handle(request, "respond", respondToMeeting));

import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { blockOrReport } from "@/modules/networking/account-repository";
import { jsonNoStore, networkingApiError } from "@/modules/networking/api-errors";
import { requireNetworkingAccount } from "@/modules/networking/attendee-route";

/** Block or report a person (#87). */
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

export const POST = withRequestContext(async (request: Request) => handle(request, "safety", blockOrReport));

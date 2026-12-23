import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { merchandiseRequestResponse, merchandiseViewResponse } from "@/modules/merchandise/card-payment-http";

/** Buying and paying for merchandise from the private registration link (#147). The token is the authorization. */
type Context = { params: Promise<{ token: string }> };

export const GET = withRequestContext(async (_request: Request, context: Context) => {
  const { token } = await context.params;
  return merchandiseViewResponse({ kind: "private-link", token });
});

export const POST = withRequestContext(async (request: Request, context: Context) => {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const { token } = await context.params;
  return merchandiseRequestResponse(request, { kind: "private-link", token }, token);
});

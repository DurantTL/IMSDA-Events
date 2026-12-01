import { z } from "zod";
import { AccessDeniedError } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { EventClosedError } from "@/modules/events/money-lock";
import { changeMerchandiseOrderSize, MerchandiseOrderActionError } from "@/modules/merchandise/order-actions";
import { merchandiseSizeChangeSchema } from "@/modules/merchandise/order-actions-domain";
import { requireMerchandiseOrderAccess } from "@/modules/merchandise/order-list";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string; orderId: string }> };

/**
 * Staff size change on one unpaid merchandise order (#148). It moves no money: the new size must sell on the same
 * price terms. Needs the same access as viewing orders (configuration plus registration or finance access). A paid or
 * comped order is refused: it keeps its line as sold.
 */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, orderId } = await context.params;
    const access = await requireMerchandiseOrderAccess(await getCurrentSession(), eventId);
    const input = merchandiseSizeChangeSchema.parse(await request.json());
    const result = await changeMerchandiseOrderSize(eventId, orderId, access.user.id, input);
    return Response.json(result, { status: result.replayed ? 200 : 201 });
  } catch (error) {
    if (error instanceof z.ZodError) return Response.json({ error: "INVALID_SIZE_CHANGE", message: error.issues[0]?.message ?? "Check the form and try again.", issues: error.issues }, { status: 400 });
    if (error instanceof SyntaxError) return Response.json({ error: "INVALID_SIZE_CHANGE", message: "Check the form and try again." }, { status: 400 });
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    if (error instanceof EventClosedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    if (error instanceof MerchandiseOrderActionError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    logError("Unable to change merchandise order size", error);
    return Response.json({ error: "MERCHANDISE_SIZE_CHANGE_FAILED", message: "The size could not be changed." }, { status: 500 });
  }
}

export const POST = withRequestContext(postHandler);

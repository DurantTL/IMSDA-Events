import { withRequestContext } from "@/lib/request-context";
import { dayPassApiError, requireDayPassStaff } from "@/modules/day-passes/api";
import { dayPassOrderActionSchema } from "@/modules/day-passes/domain";
import { applyDayPassOrderAction } from "@/modules/day-passes/repository";

type Context = { params: Promise<{ eventId: string; orderId: string }> };

/**
 * Mark an order paid (cash, check, or a Square card payment taken elsewhere) or cancel an unpaid one. Finance access only.
 * Never calls Square, never moves money; a paid order cannot be cancelled here (that is a refund).
 */
async function postHandler(request: Request, context: Context) {
  try {
    const { eventId, orderId } = await context.params;
    const checked = await requireDayPassStaff(request, eventId);
    if ("originError" in checked && checked.originError) return checked.originError;
    const input = dayPassOrderActionSchema.parse(await request.json());
    const result = await applyDayPassOrderAction(eventId, orderId, checked.access!.user.id, input);
    return Response.json(result, { status: result.replayed ? 200 : 201 });
  } catch (error) {
    return dayPassApiError(error, "Unable to apply a day pass order action", "DAY_PASS_ORDER_ACTION_FAILED");
  }
}

export const POST = withRequestContext(postHandler);

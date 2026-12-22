import { withRequestContext } from "@/lib/request-context";
import { dayPassApiError, requireDayPassStaff } from "@/modules/day-passes/api";
import { dayPassTypeCreateSchema } from "@/modules/day-passes/domain";
import { createDayPassType } from "@/modules/day-passes/repository";

type Context = { params: Promise<{ eventId: string }> };

/** Adds a pass type: a name, the day it is valid, a price and a quantity limit, all typed by staff. Finance access only. */
async function postHandler(request: Request, context: Context) {
  try {
    const { eventId } = await context.params;
    const checked = await requireDayPassStaff(request, eventId);
    if ("originError" in checked && checked.originError) return checked.originError;
    const input = dayPassTypeCreateSchema.parse(await request.json());
    return Response.json({ type: await createDayPassType(eventId, checked.access!.user.id, input) }, { status: 201 });
  } catch (error) {
    return dayPassApiError(error, "Unable to add a day pass type", "DAY_PASS_TYPE_FAILED");
  }
}

export const POST = withRequestContext(postHandler);

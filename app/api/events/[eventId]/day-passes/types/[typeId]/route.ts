import { withRequestContext } from "@/lib/request-context";
import { dayPassApiError, requireDayPassStaff } from "@/modules/day-passes/api";
import { dayPassTypeUpdateSchema } from "@/modules/day-passes/domain";
import { updateDayPassType } from "@/modules/day-passes/repository";

type Context = { params: Promise<{ eventId: string; typeId: string }> };

/** Changes or switches off a pass type. A new price applies to later orders only. Finance access only. */
async function patchHandler(request: Request, context: Context) {
  try {
    const { eventId, typeId } = await context.params;
    const checked = await requireDayPassStaff(request, eventId);
    if ("originError" in checked && checked.originError) return checked.originError;
    const input = dayPassTypeUpdateSchema.parse(await request.json());
    return Response.json({ type: await updateDayPassType(eventId, typeId, checked.access!.user.id, input) });
  } catch (error) {
    return dayPassApiError(error, "Unable to change a day pass type", "DAY_PASS_TYPE_FAILED");
  }
}

export const PATCH = withRequestContext(patchHandler);

import { withRequestContext } from "@/lib/request-context";
import { dayPassApiError, requireDayPassStaff } from "@/modules/day-passes/api";
import { dayPassSettingsSchema } from "@/modules/day-passes/domain";
import { saveDayPassSettings } from "@/modules/day-passes/repository";

type Context = { params: Promise<{ eventId: string }> };

/** Sets how long an unpaid day pass order holds its passes. Finance access only; until it is set, nothing is on sale. */
async function putHandler(request: Request, context: Context) {
  try {
    const { eventId } = await context.params;
    const checked = await requireDayPassStaff(request, eventId);
    if ("originError" in checked && checked.originError) return checked.originError;
    const input = dayPassSettingsSchema.parse(await request.json());
    return Response.json({ settings: await saveDayPassSettings(eventId, checked.access!.user.id, input) });
  } catch (error) {
    return dayPassApiError(error, "Unable to save day pass settings", "DAY_PASS_SETTINGS_FAILED");
  }
}

export const PUT = withRequestContext(putHandler);

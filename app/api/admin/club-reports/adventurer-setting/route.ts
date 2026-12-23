import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { adventurerReportApiError } from "@/modules/adventurer-reports/api-errors";
import { saveAdventurerReportSetting } from "@/modules/adventurer-reports/repository";
import { adventurerSettingInputSchema } from "@/modules/adventurer-reports/schemas";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

/** A Clubs Administrator or system administrator turns the Adventurer monthly report on or off. */
async function putHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const user = await requireClubsAdministration();
    const input = adventurerSettingInputSchema.parse(await request.json());
    return Response.json({ setting: await saveAdventurerReportSetting(input, user.id) });
  } catch (error) {
    return adventurerReportApiError(error, "Saving the settings");
  }
}

export const PUT = withRequestContext(putHandler);

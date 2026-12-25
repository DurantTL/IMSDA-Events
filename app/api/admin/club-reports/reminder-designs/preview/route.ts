import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { previewReminderDesign } from "@/modules/club-reports/monthly-reminder-design";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { previewInputSchema } from "@/modules/content-blocks/draft-schemas";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

/** Renders a reminder design as it is on screen, with made-up values (#2190). Saves and sends nothing. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    await requireClubsAdministration();
    const input = previewInputSchema.parse(await readDraftJson(request));
    return Response.json(await previewReminderDesign(input), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Previewing the design");
  }
}

export const POST = withRequestContext(postHandler);

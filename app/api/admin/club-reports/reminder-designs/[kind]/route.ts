import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { saveReminderDesign } from "@/modules/club-reports/monthly-reminder-design";
import { isReminderDesignSlug } from "@/modules/club-reports/monthly-reminder-design-domain";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { messageDraftUpdateSchema } from "@/modules/content-blocks/draft-schemas";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

/** Saves the working copy of a reminder design (#2190). The reminder keeps what was published until someone publishes. */
async function putHandler(request: Request, context: { params: Promise<{ kind: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireClubsAdministration();
    const { kind } = await context.params;
    if (!isReminderDesignSlug(kind)) return Response.json({ error: "NOT_FOUND", message: "That reminder could not be found." }, { status: 404 });
    const { baseUpdatedAt, subject, preheader, document } = messageDraftUpdateSchema.parse(await readDraftJson(request));
    const saved = await saveReminderDesign(actor, kind, { subject, preheader, document }, baseUpdatedAt);
    return Response.json(saved, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Saving the design");
  }
}

export const PUT = withRequestContext(putHandler);

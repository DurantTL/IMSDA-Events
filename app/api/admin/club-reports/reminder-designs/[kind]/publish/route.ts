import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { publishReminderDesign, restoreBuiltInReminderWording } from "@/modules/club-reports/monthly-reminder-design";
import { isReminderDesignSlug } from "@/modules/club-reports/monthly-reminder-design-domain";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

const publishSchema = z.object({ baseUpdatedAt: z.string().datetime() }).strict();
const headers = { "Cache-Control": "private, no-store" };
const notFound = () => Response.json({ error: "NOT_FOUND", message: "That reminder could not be found." }, { status: 404 });

type Context = { params: Promise<{ kind: string }> };

/** POST puts the saved design into use; DELETE goes back to the built-in wording (#2190). Neither sends anything. */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireClubsAdministration();
    const { kind } = await context.params;
    if (!isReminderDesignSlug(kind)) return notFound();
    const { baseUpdatedAt } = publishSchema.parse(await readDraftJson(request));
    return Response.json(await publishReminderDesign(actor, kind, baseUpdatedAt), { headers });
  } catch (error) {
    return draftApiError(error, "Publishing the design");
  }
}

async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireClubsAdministration();
    const { kind } = await context.params;
    if (!isReminderDesignSlug(kind)) return notFound();
    return Response.json(await restoreBuiltInReminderWording(actor, kind), { headers });
  } catch (error) {
    return draftApiError(error, "Going back to the built-in wording");
  }
}

export const POST = withRequestContext(postHandler);
export const DELETE = withRequestContext(deleteHandler);

import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { sendReminderDesignTest } from "@/modules/club-reports/monthly-reminder-design";
import { isReminderDesignSlug } from "@/modules/club-reports/monthly-reminder-design-domain";
import { draftApiError } from "@/modules/content-blocks/draft-api-errors";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { withRequestContext } from "@/lib/request-context";

/** Sends the saved design to the signed-in person's own address (#2190). The request names no address. */
async function postHandler(request: Request, context: { params: Promise<{ kind: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireClubsAdministration();
    const { kind } = await context.params;
    if (!isReminderDesignSlug(kind)) return Response.json({ error: "NOT_FOUND", message: "That reminder could not be found." }, { status: 404 });
    await sendReminderDesignTest(actor, kind);
    return Response.json({ ok: true, sentTo: actor.email }, { status: 202, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Sending the test");
  }
}

export const POST = withRequestContext(postHandler);

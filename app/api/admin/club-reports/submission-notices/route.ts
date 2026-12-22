import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubReportApiError } from "@/modules/club-reports/api-errors";
import { SubmissionNoticeError, setSubmissionNoticeRecipients } from "@/modules/club-reports/submission-notices";
import { requireClubsAdministration } from "@/modules/organizations/access";

const schema = z.object({ recipients: z.string().max(4000) }).strict();

/** A Clubs Administrator or system administrator sets who gets the morning list of submitted Monthly Records. Nobody else can. */
async function putHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireClubsAdministration();
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "INVALID_CLUB_REPORT", message: "Send a JSON request body." }, { status: 400 });
    }
    const { recipients } = schema.parse(body);
    return Response.json(await setSubmissionNoticeRecipients(recipients, actor.id), { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    if (error instanceof SubmissionNoticeError) return Response.json({ error: "INVALID_CLUB_REPORT", message: error.message }, { status: 400 });
    return clubReportApiError(error, "Changing who gets the Monthly Record summary");
  }
}

export const PUT = withRequestContext(putHandler);

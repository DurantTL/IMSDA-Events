import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { setMadeFormReplyAlertEmails } from "@/modules/club-made-forms/reply-alert";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMadeFormWriteRateLimit } from "@/modules/rate-limit/service";

type RouteContext = { params: Promise<{ organizationId: string; formId: string }> };

const bodySchema = z.object({ emails: z.union([z.string().max(4000), z.array(z.string().max(320)).max(50)]) }).strict();

/** A director or deputy sets who is emailed when a family answers (#2099). Any status; the email carries no answers. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    const limit = await checkClubMadeFormWriteRateLimit(request, viewer.actor.accountId, organizationId);
    if (!limit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "You have changed this too many times. Wait a while, then try again." }, { status: 429 }), limit);
    }
    const { emails } = bodySchema.parse(await readClubFormJson(request));
    const saved = await setMadeFormReplyAlertEmails(viewer, organizationId, formId, emails);
    return Response.json({ emails: saved.emails }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Saving a club-made form's reply alerts");
  }
}

export const PUT = withRequestContext(putHandler);

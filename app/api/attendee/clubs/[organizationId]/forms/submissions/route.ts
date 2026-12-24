import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubLeaderViewer } from "@/modules/club-forms/access";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { readClubFormFilesRequest, isMultipart } from "@/modules/club-forms/file-request";
import type { ClubFormFileInput } from "@/modules/club-forms/files";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubFormFileRateLimit } from "@/modules/rate-limit/service";
import { saveSubmissionSchema } from "@/modules/club-forms/schemas";
import { saveClubFormSubmission } from "@/modules/club-forms/submissions";

type RouteContext = { params: Promise<{ organizationId: string }> };

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0" };

/**
 * A director or deputy saves a draft or submits a club form for a member
 * (#610). The viewer is resolved server-side from the session and the club in
 * the URL; nothing in the body can name another club.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const viewer = await requireClubLeaderViewer(organizationId);
    // A save with files (#2361) is one multipart request, rate limited before the body is read.
    let payload: unknown;
    let files: ClubFormFileInput[] = [];
    if (isMultipart(request)) {
      const actor = viewer.actor.kind === "ATTENDEE" ? viewer.actor.accountId : viewer.actor.userId;
      const rateLimit = await checkClubFormFileRateLimit(request, actor, organizationId);
      if (!rateLimit.allowed) {
        return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many uploads. Try again later." }, { status: 429 }), rateLimit);
      }
      ({ payload, files } = await readClubFormFilesRequest(request));
    } else {
      payload = await readClubFormJson(request);
    }
    const input = saveSubmissionSchema.parse(payload);
    const save = { ...input, organizationId };
    const saved = files.length > 0 ? await saveClubFormSubmission(viewer, save, new Date(), files) : await saveClubFormSubmission(viewer, save);
    return Response.json({ submission: saved }, { status: 201, headers: privateHeaders });
  } catch (error) {
    return clubFormApiError(error, "Saving a club form");
  }
}

export const POST = withRequestContext(postHandler);

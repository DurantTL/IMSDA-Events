import "server-only";

import { clubFormApiError } from "@/modules/club-forms/api-errors";
import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { issueClubFormFileAccess, readClubFormFile } from "@/modules/club-forms/files";
import { FormUploadError } from "@/modules/form-uploads/policy";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubFormFileRateLimit } from "@/modules/rate-limit/service";

/**
 * The two halves of a download (#2361), shared by the club's route and the system administrator's: POST checks the person
 * and returns a link that lasts a minute; GET `?token=` checks them again and sends the file.
 */
const privateHeaders = { "Cache-Control": "private, no-store, max-age=0" };

function failure(error: unknown) {
  if (error instanceof FormUploadError) {
    return Response.json({ error: error.code, message: error.message }, { status: 403, headers: privateHeaders });
  }
  return clubFormApiError(error, "Opening a club form file");
}

export async function handleClubFormFileRequest(
  request: Request,
  input: { fileId: string; issue: boolean; viewer: () => Promise<ClubFormsViewer> },
) {
  try {
    const viewer = await input.viewer();
    if (input.issue) {
      const actor = viewer.kind === "STAFF" ? viewer.userId : viewer.kind === "CLUB_LEADER" ? (viewer.actor.kind === "ATTENDEE" ? viewer.actor.accountId : viewer.actor.userId) : "";
      const rateLimit = await checkClubFormFileRateLimit(request, actor, viewer.kind === "CLUB_LEADER" ? viewer.organizationId : "conference");
      if (!rateLimit.allowed) {
        return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many downloads. Try again later." }, { status: 429 }), rateLimit);
      }
      const { token, expiresAt } = await issueClubFormFileAccess(viewer, input.fileId);
      const url = `${new URL(request.url).pathname}?token=${encodeURIComponent(token)}`;
      return Response.json({ url, expiresAt: expiresAt.toISOString() }, { status: 201, headers: privateHeaders });
    }
    const token = new URL(request.url).searchParams.get("token");
    if (!token) throw new ClubFormError("FILE_NOT_FOUND", "That file is no longer available.");
    return await readClubFormFile(viewer, input.fileId, token);
  } catch (error) {
    return failure(error);
  }
}

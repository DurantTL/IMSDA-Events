import { findDocumentLink } from "@/modules/communications/document-links";
import { eventAssetResponse } from "@/modules/events/asset-response";
import { logError } from "@/lib/logger";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkDocumentLinkDownloadRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/**
 * The download behind an emailed private document link (#178). The signed token is the whole permission; it stops working
 * on the date the message recorded. Always a download under the file's verified type, never cached.
 */
async function getHandler(request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await context.params;
    const rateLimit = await checkDocumentLinkDownloadRateLimit(request, token);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many downloads. Try again in a few minutes." }, { status: 429 }), rateLimit);
    }
    const link = await findDocumentLink(token);
    if (link.state === "expired") {
      return Response.json({ error: "LINK_EXPIRED", message: "This link has expired." }, { status: 410 });
    }
    if (link.state !== "available") {
      return Response.json({ error: "LINK_NOT_FOUND", message: "This link does not work." }, { status: 404 });
    }
    const response = await eventAssetResponse(
      { displayName: link.file.filename, contentType: link.file.contentType, storageKey: link.file.storageKey },
      "attachment",
    );
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    return applyRateLimitHeaders(response, rateLimit);
  } catch (error) {
    logError("Opening an emailed document link failed", error);
    return Response.json({ error: "DOCUMENT_UNAVAILABLE", message: "The file could not be opened." }, { status: 500 });
  }
}

export const GET = withRequestContext(getHandler);

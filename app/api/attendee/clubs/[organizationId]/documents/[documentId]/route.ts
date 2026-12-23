import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubDocumentsRateLimitKey, requireClubDocumentsAccess } from "@/modules/club-documents/access";
import { clubDocumentApiError } from "@/modules/club-documents/api-errors";
import { clubDocumentResponse, deleteClubDocument } from "@/modules/club-documents/repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubDocumentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; documentId: string }> };

/**
 * Downloads one of the club's documents (#1708), for the club's own director or deputy only. The club role and the feature
 * are checked on every request and the file is looked up inside that club, so there is no public or guessable address.
 * Always an attachment, with the form uploads' safety headers; audited with ids, type and size only.
 */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { organizationId, documentId } = await context.params;
    const { access, actor } = await requireClubDocumentsAccess(organizationId);
    return (await clubDocumentResponse(organizationId, documentId, access.capabilities, actor))
      ?? Response.json({ error: "DOCUMENT_NOT_FOUND", message: "That file could not be found." }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return clubDocumentApiError(error, "Downloading a club document");
  }
}

/** Deletes one of the club's documents and its stored file. Audited with ids, type and size only. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, documentId } = await context.params;
    const { access, actor } = await requireClubDocumentsAccess(organizationId);
    const rateLimit = await checkClubDocumentsRateLimit(request, clubDocumentsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    await deleteClubDocument(organizationId, documentId, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ deleted: true }), rateLimit);
  } catch (error) {
    return clubDocumentApiError(error, "Deleting a club document");
  }
}

export const GET = withRequestContext(getHandler);
export const DELETE = withRequestContext(deleteHandler);

import { readFormDataWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubDocumentsRateLimitKey, requireClubDocumentsAccess } from "@/modules/club-documents/access";
import { clubDocumentApiError } from "@/modules/club-documents/api-errors";
import { CLUB_DOCUMENT_BODY_OVERHEAD_BYTES, CLUB_DOCUMENT_MAX_BYTES, clubDocumentFileMessages } from "@/modules/club-documents/domain";
import { addClubDocument } from "@/modules/club-documents/repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubDocumentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

const MAX_BODY_BYTES = CLUB_DOCUMENT_MAX_BYTES + CLUB_DOCUMENT_BODY_OVERHEAD_BYTES;

/**
 * The club's director or deputy uploads a file (form field `file`) to the club's documents (#1708). Only while the club has
 * documents switched on; another club, a registrar, a reporter, an Area Coordinator and staff without an act-as get a refusal.
 * The type is read from the bytes and the size limits are checked on the server. Audited with ids, type and size only.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { access, actor } = await requireClubDocumentsAccess(organizationId);
    const rateLimit = await checkClubDocumentsRateLimit(request, clubDocumentsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    // The size is checked against the declared length before the body is read.
    const declaredLength = request.headers.get("content-length");
    if (declaredLength === null || !/^\d+$/.test(declaredLength)) {
      return Response.json({ error: "LENGTH_REQUIRED", message: "The upload must state its size." }, { status: 411 });
    }
    if (Number(declaredLength) > MAX_BODY_BYTES) {
      return Response.json({ error: "FILE_TOO_LARGE", message: clubDocumentFileMessages.FILE_TOO_LARGE }, { status: 413 });
    }
    let file: FormDataEntryValue | null = null;
    try {
      const form = await readFormDataWithLimit(request, MAX_BODY_BYTES);
      if (!form) return Response.json({ error: "FILE_TOO_LARGE", message: clubDocumentFileMessages.FILE_TOO_LARGE }, { status: 413 });
      file = form.get("file");
    } catch {
      // A body that is not a readable form is the same as no file.
    }
    if (!(file instanceof File)) {
      return Response.json({ error: "FILE_REQUIRED", message: clubDocumentFileMessages.FILE_REQUIRED }, { status: 422 });
    }
    const document = await addClubDocument(
      organizationId,
      { bytes: new Uint8Array(await file.arrayBuffer()), claimedType: file.type, fileName: file.name },
      access.capabilities,
      actor,
    );
    return applyRateLimitHeaders(Response.json({ document: { id: document.id, byteSize: document.byteSize } }, { status: 201 }), rateLimit);
  } catch (error) {
    return clubDocumentApiError(error, "Uploading a club document");
  }
}

export const POST = withRequestContext(postHandler);

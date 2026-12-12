import { readFormDataWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubLedgerRateLimitKey, requireClubLedgerAccess } from "@/modules/club-ledger/access";
import { clubLedgerApiError } from "@/modules/club-ledger/api-errors";
import {
  CLUB_LEDGER_RECEIPT_BODY_OVERHEAD_BYTES,
  CLUB_LEDGER_RECEIPT_MAX_BYTES,
  clubLedgerReceiptFileMessages,
} from "@/modules/club-ledger/receipt-rules";
import { addClubLedgerReceipt, clubLedgerReceiptResponse, removeClubLedgerReceipt } from "@/modules/club-ledger/receipts";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubLedgerRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; entryId: string }> };

const MAX_BODY_BYTES = CLUB_LEDGER_RECEIPT_MAX_BYTES + CLUB_LEDGER_RECEIPT_BODY_OVERHEAD_BYTES;
const noReceipt = () => Response.json({ error: "RECEIPT_NOT_FOUND", message: "That line has no receipt." }, { status: 404, headers: { "Cache-Control": "private, no-store" } });

/**
 * One ledger line's paper receipt (#1693, piece 3), for the club's own director or deputy only. The club role and the
 * feature are checked on every request, and the line is looked up inside that club, so there is no public or guessable
 * address: another club, a registrar, a reporter, an Area Coordinator, staff without an act-as and anyone signed out get a
 * refusal or "not found".
 */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { organizationId, entryId } = await context.params;
    const { actor } = await requireClubLedgerAccess(organizationId);
    return (await clubLedgerReceiptResponse(organizationId, entryId, actor)) ?? noReceipt();
  } catch (error) {
    return clubLedgerApiError(error, "Opening a club ledger receipt");
  }
}

/** Attaches a photo or PDF (form field `file`) to a line that has none, or swaps it in for the current one when the form says `replace=1`. The type is read from the bytes. Audited with ids only. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, entryId } = await context.params;
    const { access, actor } = await requireClubLedgerAccess(organizationId);
    const rateLimit = await checkClubLedgerRateLimit(request, clubLedgerRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    // The size is checked against the declared length before the body is read.
    const declaredLength = request.headers.get("content-length");
    if (declaredLength === null || !/^\d+$/.test(declaredLength)) {
      return Response.json({ error: "LENGTH_REQUIRED", message: "The upload must state its size." }, { status: 411 });
    }
    if (Number(declaredLength) > MAX_BODY_BYTES) {
      return Response.json({ error: "FILE_TOO_LARGE", message: clubLedgerReceiptFileMessages.FILE_TOO_LARGE }, { status: 413 });
    }
    let file: FormDataEntryValue | null = null;
    let replace = false;
    try {
      const form = await readFormDataWithLimit(request, MAX_BODY_BYTES);
      if (!form) {
        return Response.json({ error: "FILE_TOO_LARGE", message: clubLedgerReceiptFileMessages.FILE_TOO_LARGE }, { status: 413 });
      }
      file = form.get("file");
      replace = form.get("replace") === "1";
    } catch {
      // A body that is not a readable form is the same as no file.
    }
    if (!(file instanceof File)) {
      return Response.json({ error: "FILE_REQUIRED", message: clubLedgerReceiptFileMessages.FILE_REQUIRED }, { status: 422 });
    }
    const receipt = await addClubLedgerReceipt(
      organizationId,
      entryId,
      { bytes: new Uint8Array(await file.arrayBuffer()), claimedType: file.type, fileName: file.name },
      access.capabilities,
      actor,
      { replace },
    );
    return applyRateLimitHeaders(Response.json({ receipt }, { status: 201 }), rateLimit);
  } catch (error) {
    return clubLedgerApiError(error, "Attaching a club ledger receipt");
  }
}

/** Removes the receipt and deletes the file. Audited with ids only; the line itself is untouched. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, entryId } = await context.params;
    const { access, actor } = await requireClubLedgerAccess(organizationId);
    const rateLimit = await checkClubLedgerRateLimit(request, clubLedgerRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const removed = await removeClubLedgerReceipt(organizationId, entryId, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ receipt: removed }), rateLimit);
  } catch (error) {
    return clubLedgerApiError(error, "Removing a club ledger receipt");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
export const DELETE = withRequestContext(deleteHandler);

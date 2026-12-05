import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubLedgerRateLimitKey, requireClubLedgerAccess } from "@/modules/club-ledger/access";
import { clubLedgerApiError } from "@/modules/club-ledger/api-errors";
import { recordDuesPayment } from "@/modules/club-ledger/dues-repository";
import { clubDuesPaymentSchema } from "@/modules/club-ledger/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubLedgerRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; memberId: string }> };

/**
 * The club's director or deputy records a dues payment for a member: one money-in line under Dues, linked to the member
 * (#1693). Part payments are fine. The same `idempotencyKey` sent twice adds one line (the second answer is 200 with the
 * first line). Voiding the line, with the ledger's void, un-pays it. Audited.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, memberId } = await context.params;
    const { access, actor } = await requireClubLedgerAccess(organizationId);
    const rateLimit = await checkClubLedgerRateLimit(request, clubLedgerRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubDuesPaymentSchema.parse(await readRosterJson(request));
    const { id, duplicate } = await recordDuesPayment(organizationId, memberId, input, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ entry: { id }, duplicate }, { status: duplicate ? 200 : 201 }), rateLimit);
  } catch (error) {
    return clubLedgerApiError(error, "Recording a dues payment");
  }
}

export const POST = withRequestContext(postHandler);

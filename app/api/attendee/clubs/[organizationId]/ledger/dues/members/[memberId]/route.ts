import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubLedgerRateLimitKey, requireClubLedgerAccess } from "@/modules/club-ledger/access";
import { clubLedgerApiError } from "@/modules/club-ledger/api-errors";
import { setMemberDuesAmount } from "@/modules/club-ledger/dues-repository";
import { clubDuesMemberAmountSchema } from "@/modules/club-ledger/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubLedgerRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; memberId: string }> };

/** The club's director or deputy sets one member's own dues amount (zero waives it), or clears it with `null` (#1693). Audited. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, memberId } = await context.params;
    const { access, actor } = await requireClubLedgerAccess(organizationId);
    const rateLimit = await checkClubLedgerRateLimit(request, clubLedgerRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubDuesMemberAmountSchema.parse(await readRosterJson(request));
    const member = await setMemberDuesAmount(organizationId, memberId, input, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ member }), rateLimit);
  } catch (error) {
    return clubLedgerApiError(error, "Setting a member's dues amount");
  }
}

export const PUT = withRequestContext(putHandler);

import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubLedgerRateLimitKey, requireClubLedgerAccess } from "@/modules/club-ledger/access";
import { clubLedgerApiError } from "@/modules/club-ledger/api-errors";
import { voidClubLedgerEntry } from "@/modules/club-ledger/repository";
import { clubLedgerVoidSchema } from "@/modules/club-ledger/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubLedgerRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; entryId: string }> };

/** The club's director or deputy voids one of their own club's ledger lines with a reason (#1693). The line stays in the history. Audited. */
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
    const input = clubLedgerVoidSchema.parse(await readRosterJson(request));
    const entry = await voidClubLedgerEntry(organizationId, entryId, input, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ entry }), rateLimit);
  } catch (error) {
    return clubLedgerApiError(error, "Voiding a club ledger line");
  }
}

export const POST = withRequestContext(postHandler);

import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubLedgerRateLimitKey, requireClubLedgerAccess } from "@/modules/club-ledger/access";
import { clubLedgerApiError } from "@/modules/club-ledger/api-errors";
import { updateClubLedgerEntry } from "@/modules/club-ledger/repository";
import { clubLedgerEntrySchema } from "@/modules/club-ledger/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubLedgerRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string; entryId: string }> };

/** The club's director or deputy changes one of their own club's ledger lines (#1693). A voided line can't be changed. Audited. There is no delete: a line is voided instead. */
async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, entryId } = await context.params;
    const { access, actor } = await requireClubLedgerAccess(organizationId);
    const rateLimit = await checkClubLedgerRateLimit(request, clubLedgerRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubLedgerEntrySchema.parse(await readRosterJson(request));
    const entry = await updateClubLedgerEntry(organizationId, entryId, input, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ entry }), rateLimit);
  } catch (error) {
    return clubLedgerApiError(error, "Changing a club ledger line");
  }
}

export const PATCH = withRequestContext(patchHandler);

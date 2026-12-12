import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubLedgerRateLimitKey, requireClubLedgerAccess } from "@/modules/club-ledger/access";
import { clubLedgerApiError } from "@/modules/club-ledger/api-errors";
import { loadClubDues, setClubDues } from "@/modules/club-ledger/dues-repository";
import { clubDuesSettingSchema } from "@/modules/club-ledger/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubLedgerRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };

/**
 * The club's director or deputy reads the club's dues for a club year (`?clubYear=2026-27`, the current club year by
 * default): each member's amount due, paid and still owed (#1693). Same access as the ledger.
 */
async function getHandler(request: Request, context: RouteContext) {
  try {
    const { organizationId } = await context.params;
    const { access } = await requireClubLedgerAccess(organizationId);
    const clubYear = new URL(request.url).searchParams.get("clubYear") ?? undefined;
    const dues = await loadClubDues(organizationId, access.capabilities, clubYear);
    if (!dues) return Response.json({ error: "NOT_FOUND", message: "That page could not be found." }, { status: 404 });
    return Response.json({ dues });
  } catch (error) {
    return clubLedgerApiError(error, "Reading the club dues");
  }
}

/** The club's director or deputy sets the dues for a club year: one amount, and optionally one per member type (#1693). Audited. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { access, actor } = await requireClubLedgerAccess(organizationId);
    const rateLimit = await checkClubLedgerRateLimit(request, clubLedgerRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubDuesSettingSchema.parse(await readRosterJson(request));
    const setting = await setClubDues(organizationId, input, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ setting }), rateLimit);
  } catch (error) {
    return clubLedgerApiError(error, "Setting the club dues");
  }
}

export const GET = withRequestContext(getHandler);
export const PUT = withRequestContext(putHandler);

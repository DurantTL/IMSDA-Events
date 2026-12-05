import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { readRosterJson } from "@/modules/club-rosters/api-errors";
import { clubLedgerRateLimitKey, requireClubLedgerAccess } from "@/modules/club-ledger/access";
import { clubLedgerApiError } from "@/modules/club-ledger/api-errors";
import { addClubLedgerEntry, loadClubLedger } from "@/modules/club-ledger/repository";
import { clubLedgerEntrySchema } from "@/modules/club-ledger/schemas";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubLedgerRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };

/**
 * The club's director or deputy reads the club ledger for a year (`?year=YYYY`, the current year by default) (#1693).
 * Only while the club has the ledger switched on; another club, a registrar, a reporter, an Area Coordinator and staff
 * without an act-as get a refusal.
 */
async function getHandler(request: Request, context: RouteContext) {
  try {
    const { organizationId } = await context.params;
    const { access } = await requireClubLedgerAccess(organizationId);
    const year = new URL(request.url).searchParams.get("year") ?? undefined;
    const ledger = await loadClubLedger(organizationId, access.capabilities, year);
    if (!ledger) return Response.json({ error: "NOT_FOUND", message: "That page could not be found." }, { status: 404 });
    return Response.json({ ledger });
  } catch (error) {
    return clubLedgerApiError(error, "Reading the club ledger");
  }
}

/** The club's director or deputy adds a money in or money out line to the club ledger (#1693). Every add is audited. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { access, actor } = await requireClubLedgerAccess(organizationId);
    const rateLimit = await checkClubLedgerRateLimit(request, clubLedgerRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many changes. Try again later." }, { status: 429 }), rateLimit);
    }
    const input = clubLedgerEntrySchema.parse(await readRosterJson(request));
    const entry = await addClubLedgerEntry(organizationId, input, access.capabilities, actor);
    return applyRateLimitHeaders(Response.json({ entry }, { status: 201 }), rateLimit);
  } catch (error) {
    return clubLedgerApiError(error, "Adding a club ledger line");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);

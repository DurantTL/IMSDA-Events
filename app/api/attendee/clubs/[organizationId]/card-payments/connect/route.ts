import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubPaymentsRateLimitKey, requireClubPaymentsAccess } from "@/modules/club-payments/access";
import { clubPaymentApiError } from "@/modules/club-payments/api-errors";
import { BUILT_CLUB_PAYMENT_PROVIDERS, type ClubPaymentProviderKey } from "@/modules/club-payments/domain";
import { startClubPaymentConnection } from "@/modules/club-payments/repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubPaymentsRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

/** Which company the director chose. No body means Square, as before Stripe existed. */
async function chosenProvider(request: Request): Promise<ClubPaymentProviderKey | null> {
  const text = await request.text().catch(() => "");
  if (!text.trim()) return "SQUARE";
  try {
    const value = (JSON.parse(text) as { provider?: unknown }).provider;
    if (value === undefined) return "SQUARE";
    return typeof value === "string" && (BUILT_CLUB_PAYMENT_PROVIDERS as readonly string[]).includes(value) ? value as ClubPaymentProviderKey : null;
  } catch {
    return null;
  }
}

/**
 * The club's director or deputy starts connecting the church's Square, Stripe or PayPal account (#2093, #2096, #2102). Only while the club has Card
 * payments switched on. Answers with the address of the payment company's own sign-in page; nothing is connected until the person
 * signs in there and comes back.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { actor } = await requireClubPaymentsAccess(organizationId, { featureRequired: true });
    const rateLimit = await checkClubPaymentsRateLimit(request, clubPaymentsRateLimitKey(actor), organizationId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many tries. Try again later." }, { status: 429 }), rateLimit);
    }
    const provider = await chosenProvider(request);
    if (!provider) return applyRateLimitHeaders(Response.json({ error: "INVALID_PROVIDER", message: "Choose Square, Stripe or PayPal." }, { status: 400 }), rateLimit);
    const { redirectUrl } = await startClubPaymentConnection(organizationId, provider, actor);
    return applyRateLimitHeaders(Response.json({ redirectUrl }, { headers: { "cache-control": "no-store" } }), rateLimit);
  } catch (error) {
    return clubPaymentApiError(error, "Starting a club card payment connection");
  }
}

export const POST = withRequestContext(postHandler);

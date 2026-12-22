import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { createAuthorizedAttendeePass } from "@/modules/checkin/attendee-pass-repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkPublicManageRateLimit } from "@/modules/rate-limit/service";
import { isWalletProviderSlug } from "@/modules/wallet/domain";
import { issueWalletPass } from "@/modules/wallet/issue";
import { walletError, walletPassResponse } from "@/modules/wallet/response";

type RouteContext = { params: Promise<{ token: string; attendeeId: string; provider: string }> };

/** A wallet pass from the private management link (#267), authorized the same way as the QR picture. */
async function getHandler(request: Request, context: RouteContext) {
  try {
    const { token, attendeeId, provider } = await context.params;
    const rateLimit = await checkPublicManageRateLimit(request, token, "pass");
    if (!rateLimit.allowed) return applyRateLimitHeaders(walletError(429, "Too many pass requests. Try again later."), rateLimit);

    const pass = isWalletProviderSlug(provider) ? await createAuthorizedAttendeePass(token, attendeeId) : null;
    const issued = pass && isWalletProviderSlug(provider) ? await issueWalletPass(provider, attendeeId, pass) : null;
    return applyRateLimitHeaders(
      issued ? walletPassResponse(issued) : walletError(404, "A wallet pass is not available. Show the QR pass, or give your name at check-in."),
      rateLimit,
    );
  } catch (error) {
    logError("Wallet pass could not be made.", error);
    return walletError(500, "The wallet pass could not be made. Show the QR pass, or give your name at check-in.");
  }
}

export const GET = withRequestContext(getHandler);

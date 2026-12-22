import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { createAccountAttendeePass } from "@/modules/checkin/attendee-pass-repository";
import { isWalletProviderSlug } from "@/modules/wallet/domain";
import { issueWalletPass } from "@/modules/wallet/issue";
import { walletError, walletPassResponse } from "@/modules/wallet/response";

type RouteContext = { params: Promise<{ registrationId: string; attendeeId: string; provider: string }> };

/** A wallet pass from the attendee account (#267), authorized the same way as the QR picture. */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { account, via } = await getCurrentAttendee();
    if (!account) return walletError(401, "Sign in to add a pass to your wallet.");
    if (via !== "attendee") return walletError(403, "Switch to your attendee account to add a pass to your wallet.");
    if (await attendeeSignInStepPending()) return walletError(403, "Finish two-step sign-in to add a pass to your wallet.");

    const { registrationId, attendeeId, provider } = await context.params;
    const pass = isWalletProviderSlug(provider) ? await createAccountAttendeePass(account.verifiedEmail, registrationId, attendeeId) : null;
    const issued = pass && isWalletProviderSlug(provider) ? await issueWalletPass(provider, attendeeId, pass) : null;
    return issued ? walletPassResponse(issued) : walletError(404, "A wallet pass is not available. Show the QR pass, or give your name at check-in.");
  } catch (error) {
    logError("Wallet pass could not be made.", error);
    return walletError(500, "The wallet pass could not be made. Show the QR pass, or give your name at check-in.");
  }
}

export const GET = withRequestContext(getHandler);

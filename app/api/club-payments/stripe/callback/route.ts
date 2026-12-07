import { withRequestContext } from "@/lib/request-context";
import { handleClubPaymentCallback } from "@/modules/club-payments/oauth-callback";

/** Where Stripe Connect sends the person back after the sign-in (#2096). See `handleClubPaymentCallback`. */
export const GET = withRequestContext((request: Request) => handleClubPaymentCallback(request, "STRIPE"));

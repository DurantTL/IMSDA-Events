import { withRequestContext } from "@/lib/request-context";
import { handleClubPaymentCallback } from "@/modules/club-payments/oauth-callback";

/** Where PayPal sends the church back to after the partner sign-up (#2102). See `handleClubPaymentCallback`. */
export const GET = withRequestContext((request: Request) => handleClubPaymentCallback(request, "PAYPAL"));

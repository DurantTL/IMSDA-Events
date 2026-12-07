import { withRequestContext } from "@/lib/request-context";
import { handleClubPaymentCallback } from "@/modules/club-payments/oauth-callback";

/** Where Square sends the person back after the sign-in (#2093). See `handleClubPaymentCallback`. */
export const GET = withRequestContext((request: Request) => handleClubPaymentCallback(request, "SQUARE"));

import { clubPaymentApiError } from "@/modules/club-payments/api-errors";
import { ClubChargeError } from "@/modules/club-payments/charge-repository";

/** Route errors for club charges (#2094): a plain sentence of ours, never anything the payment provider said. */
export function clubChargeApiError(error: unknown, action: string) {
  if (error instanceof ClubChargeError) {
    const status = error.code === "NOT_FOUND" || error.code === "MEMBER_NOT_FOUND"
      ? 404
      : error.code === "DATE_IN_PAST" || error.code === "DATE_TOO_FAR"
        ? 400
      : error.code === "EMAIL_NOT_CONFIGURED" || error.code === "PAYMENT_UNCERTAIN"
        ? 503
        : error.code === "PAYMENT_FAILED"
          ? 402
          : 409;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  return clubPaymentApiError(error, action);
}

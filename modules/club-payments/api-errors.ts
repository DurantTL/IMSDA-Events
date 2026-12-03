import { ZodError } from "zod";
import { AccessDeniedError } from "@/modules/access/authorization";
import { ClubPaymentError } from "@/modules/club-payments/repository";
import { rosterApiError } from "@/modules/club-rosters/api-errors";

/**
 * Route errors for club card payments (#2093). A typed error carries a plain sentence of ours; nothing from the payment
 * provider, and never a token, reaches a response.
 */
export function clubPaymentApiError(error: unknown, action: string) {
  if (error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof ZodError) {
    return Response.json({ error: "INVALID_CLUB_PAYMENT_REQUEST", message: error.issues[0]?.message ?? "That request was not valid." }, { status: 400 });
  }
  if (error instanceof ClubPaymentError) {
    const status = error.code === "NOT_FOUND" ? 404 : error.code === "NOT_CONFIGURED" || error.code === "PROVIDER_UNAVAILABLE" || error.code === "DATA_KEY_UNAVAILABLE" ? 503 : 409;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  return rosterApiError(error, action);
}

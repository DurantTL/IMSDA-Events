import { z } from "zod";
import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { EventClosedError } from "@/modules/events/money-lock";
import { splitPaymentSchema } from "@/modules/payments/split-payment-domain";
import { recordSplitPayment, SplitPaymentError } from "@/modules/payments/split-payment-repository";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

/** One check or cash for several registrations of this event (#118). Finance only. */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "MANAGE_FINANCE", findActiveMembership);
    const input = splitPaymentSchema.parse(await request.json());
    const result = await recordSplitPayment(eventId, access.user, input);
    return Response.json(result, { status: result.replayedAt ? 200 : 201 });
  } catch (error) {
    if (error instanceof z.ZodError) return Response.json({ error: "INVALID_PAYMENT", issues: error.issues }, { status: 400 });
    if (error instanceof SyntaxError) return Response.json({ error: "INVALID_PAYMENT" }, { status: 400 });
    if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    if (error instanceof EventClosedError) return Response.json({ error: error.code, message: error.message }, { status: error.status });
    if (error instanceof SplitPaymentError) {
      const status = error.code === "SPLIT_PAYMENTS_OFF" ? 403 : error.code === "REGISTRATION_NOT_FOUND" ? 404 : 409;
      return Response.json({ error: error.code, message: error.message }, { status });
    }
    logError("Recording a shared payment failed", error);
    return Response.json({ error: "SPLIT_PAYMENT_FAILED", message: "Unable to record the payment." }, { status: 500 });
  }
}

export const POST = withRequestContext(postHandler);

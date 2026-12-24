import type { PrismaClient } from "@prisma/client";

/**
 * The card payment attempt started on this site that a Square payment belongs to, if any: by the payment id, by the
 * reference id the checkout sends (the attempt id), or by a Pay on Square link's order id. The same environment only.
 */
export function findAttemptForSquarePayment(
  client: Pick<PrismaClient, "paymentAttempt">,
  environment: string,
  square: { id: string; referenceId?: string | null; orderId?: string | null },
) {
  return client.paymentAttempt.findFirst({
    where: {
      provider: "SQUARE",
      environment,
      OR: [
        { providerPaymentId: square.id },
        ...(square.referenceId ? [{ id: square.referenceId }] : []),
        ...(square.orderId ? [{ hostedCheckout: { is: { providerOrderId: square.orderId } } }] : []),
      ],
    },
    select: {
      id: true,
      eventId: true,
      registrationId: true,
      status: true,
      amountCents: true,
      currency: true,
      duplicateReason: true,
      providerPaymentId: true,
      registration: { select: { confirmationCode: true } },
    },
  });
}

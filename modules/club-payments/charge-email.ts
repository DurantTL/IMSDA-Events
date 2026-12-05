import { formatCents } from "@/modules/payments/format-cents";

/**
 * The two emails a club charge sends (#2094), pure: the private pay link (to the one address a director typed) and the
 * receipt (to the address the payer gave). Both are sent in the club's name and carry no card detail. The receipt says
 * what was paid, the card fee separately when the payer paid it, and the total.
 */
export const CLUB_CHARGE_LINK_TEMPLATE_KEY = "CLUB_CHARGE_LINK";
export const CLUB_CHARGE_RECEIPT_TEMPLATE_KEY = "CLUB_CHARGE_RECEIPT";

export function clubChargeLinkEmail(input: { clubName: string; description: string; amountCents: number; payUrl: string; productName: string }) {
  return {
    subject: `${input.clubName}: a payment is waiting for you`,
    bodyText: [
      "Hello,",
      "",
      `${input.clubName} has asked you to pay ${formatCents(input.amountCents)} for: ${input.description}.`,
      "",
      "You can pay by card here:",
      "",
      input.payUrl,
      "",
      "A card fee may be added on the page before you pay; you will see the total first. Please don't forward this email: anyone who has the link can open the payment page.",
      "",
      `Sent for ${input.clubName} through ${input.productName}.`,
    ].join("\n"),
  };
}

export function clubChargeReceiptEmail(input: {
  clubName: string;
  description: string;
  amountCents: number;
  surchargeCents: number;
  paidOn: string;
  productName: string;
}) {
  const total = input.amountCents + input.surchargeCents;
  return {
    subject: `${input.clubName}: receipt for your payment`,
    bodyText: [
      "Hello,",
      "",
      `Thank you. ${input.clubName} received your card payment on ${input.paidOn}.`,
      "",
      `For: ${input.description}`,
      `Amount: ${formatCents(input.amountCents)}`,
      ...(input.surchargeCents > 0 ? [`Card fee: ${formatCents(input.surchargeCents)}`] : []),
      `Total charged: ${formatCents(total)}`,
      "",
      "Keep this email as your receipt. Questions about this payment go to the club's director.",
      "",
      `Sent for ${input.clubName} through ${input.productName}.`,
    ].join("\n"),
  };
}

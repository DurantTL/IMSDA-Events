import { formatCents } from "@/modules/payments/format-cents";

/**
 * The two emails a club charge sends (#2094), pure: the private pay link (to the one address a director typed) and the
 * receipt (to the address the payer gave). Both are sent in the club's name and carry no card detail. The receipt says
 * what was paid, the card fee separately when the payer paid it, and the total.
 */
export const CLUB_CHARGE_LINK_TEMPLATE_KEY = "CLUB_CHARGE_LINK";
export const CLUB_CHARGE_RECEIPT_TEMPLATE_KEY = "CLUB_CHARGE_RECEIPT";
export const CLUB_CHARGE_PLAN_DUE_TEMPLATE_KEY = "CLUB_CHARGE_PLAN_DUE";
export const CLUB_CHARGE_PLAN_REMINDER_TEMPLATE_KEY = "CLUB_CHARGE_PLAN_REMINDER";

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

/**
 * The two emails a payment plan part sends (#2289): the link on its due date, and one reminder a week later. Each makes a
 * new link, because only the old link's hash is kept, so both say the earlier one stops working.
 */
export function clubChargePlanEmail(input: {
  kind: "DUE" | "REMINDER";
  clubName: string;
  description: string;
  amountCents: number;
  sequence: number;
  partCount: number;
  dueOn: string;
  payUrl: string;
  productName: string;
}) {
  const which = `payment ${input.sequence} of ${input.partCount}`;
  const reminder = input.kind === "REMINDER";
  return {
    subject: reminder ? `${input.clubName}: reminder for ${which}` : `${input.clubName}: ${which} is due`,
    bodyText: [
      "Hello,",
      "",
      reminder
        ? `This is a reminder from ${input.clubName}. We have not received ${which} of ${formatCents(input.amountCents)} for: ${input.description}. It was due ${input.dueOn}.`
        : `${input.clubName} has asked you to pay ${formatCents(input.amountCents)} for: ${input.description}. This is ${which}, due ${input.dueOn}.`,
      "",
      "You can pay by card here:",
      "",
      input.payUrl,
      "",
      "This link replaces any earlier link for this payment. A card fee may be added on the page before you pay; you will see the total first. Please don't forward this email: anyone who has the link can open the payment page.",
      "",
      `Sent for ${input.clubName} through ${input.productName}.`,
    ].join("\n"),
  };
}

import type { AutopayGiveUpReason } from "@/modules/club-payments/autopay-domain";
import { formatCents } from "@/modules/payments/format-cents";

/**
 * The emails of automatic charging (#2366), pure. They name the club, what the plan is for, amounts, dates and the short
 * card label, never more of a card. The receipt is the ordinary charge receipt with the lines below added.
 */
export const CLUB_AUTOPAY_CONFIRMATION_TEMPLATE_KEY = "CLUB_AUTOPAY_CONFIRMATION";
export const CLUB_AUTOPAY_DECLINED_TEMPLATE_KEY = "CLUB_AUTOPAY_DECLINED";
export const CLUB_AUTOPAY_DIRECTOR_TEMPLATE_KEY = "CLUB_AUTOPAY_DIRECTOR";

export type PayLinkReason = Exclude<AutopayGiveUpReason, "PAY_LINK_SENT">;

const PAYER_REASONS: Record<Exclude<PayLinkReason, "DECLINED">, string> = {
  AMOUNT_CHANGED: "because the total is no longer what you agreed to",
  TOO_LATE: "because it could not be charged in the week after it was due",
  UNCONFIRMED: "because an earlier try was never completed",
  NOT_ACCEPTED: "because the payment company would not accept the charge",
};
const DIRECTOR_REASONS: Record<PayLinkReason, string> = {
  DECLINED: "The card was refused twice.",
  AMOUNT_CHANGED: "The total is no longer what the payer agreed to.",
  TOO_LATE: "It could not be charged within a week of its due date.",
  UNCONFIRMED: "Conference staff confirmed an unanswered charge was not made.",
  NOT_ACCEPTED: "The payment company would not accept the charge request, and conference staff have been alerted.",
};

const stopLines = (stopUrl: string) => ["To stop future automatic charges, open this link:", "", stopUrl];
const signOff = (clubName: string, productName: string) => ["", `Sent for ${clubName} through ${productName}.`];

export function autopayConfirmationEmail(input: { clubName: string; description: string; cardLabel: string; schedule: string; alreadyEmailed: string; stopUrl: string; productName: string }) {
  return {
    subject: `${input.clubName}: automatic charges are set up`,
    bodyText: [
      "Hello,",
      "",
      `You chose automatic charges for: ${input.description}. Your ${input.cardLabel} is saved with the payment company and will be charged on these dates:`,
      "",
      ...input.schedule.split("; "),
      "",
      ...(input.alreadyEmailed ? [`You were already emailed a link to pay these, so they are not charged automatically: ${input.alreadyEmailed}.`, ""] : []),
      "Stopping does not refund what you have paid, and you still owe the rest to the club.",
      "",
      ...stopLines(input.stopUrl),
      ...signOff(input.clubName, input.productName),
    ].join("\n"),
  };
}

export function autopayReceiptLines(stopUrl: string): string[] {
  return ["This was an automatic charge to your saved card.", "", ...stopLines(stopUrl)];
}

export function autopaySetupFailedEmail(input: { clubName: string; description: string; productName: string }) {
  return {
    subject: `${input.clubName}: automatic charges were not set up`,
    bodyText: [
      "Hello,",
      "",
      `Your payment for ${input.description} was received. We could not save your card, so no automatic charges are set up.`,
      "",
      "You will be emailed a link to pay each later payment when it is due.",
      ...signOff(input.clubName, input.productName),
    ].join("\n"),
  };
}

export function autopayRetryEmail(input: { clubName: string; description: string; amountCents: number; retryOn: string; stopUrl: string; productName: string }) {
  return {
    subject: `${input.clubName}: your card was not charged`,
    bodyText: [
      "Hello,",
      "",
      `We could not charge your saved card ${formatCents(input.amountCents)} for: ${input.description}.`,
      "",
      `We will try once more on ${input.retryOn}. If your card company needs to hear from you, please contact it before then.`,
      "",
      ...stopLines(input.stopUrl),
      ...signOff(input.clubName, input.productName),
    ].join("\n"),
  };
}

/** Sent when automatic charging of a part has ended without a payment. It carries the part's pay link. */
export function autopayPayLinkEmail(input: { clubName: string; description: string; amountCents: number; sequence: number; partCount: number; dueOn: string; payUrl: string; reason: PayLinkReason; productName: string }) {
  const which = `payment ${input.sequence} of ${input.partCount}`;
  return {
    subject: `${input.clubName}: please pay ${which}`,
    bodyText: [
      "Hello,",
      "",
      input.reason === "DECLINED"
        ? `We could not charge your saved card for ${which}, ${formatCents(input.amountCents)}, for: ${input.description}. It was due ${input.dueOn}, and we will not try the card again for this payment.`
        : `We did not charge your saved card for ${which}, ${formatCents(input.amountCents)}, for: ${input.description}, due ${input.dueOn}, ${PAYER_REASONS[input.reason]}.`,
      "",
      "Please pay here:",
      "",
      input.payUrl,
      "",
      "A card fee may be added on the page before you pay; you will see the total first. Please don't forward this email: anyone who has the link can open the payment page.",
      ...signOff(input.clubName, input.productName),
    ].join("\n"),
  };
}

export function autopayDirectorEmail(input: { clubName: string; description: string; amountCents: number; sequence: number; partCount: number; chargesUrl: string; reason: PayLinkReason; productName: string }) {
  return {
    subject: `${input.clubName}: an automatic charge did not go through`,
    bodyText: [
      "Hello,",
      "",
      `Automatic charging stopped for payment ${input.sequence} of ${input.partCount}, ${formatCents(input.amountCents)}, of the plan for: ${input.description}. ${DIRECTOR_REASONS[input.reason]}`,
      "",
      "The payer will be emailed a link to pay, as soon as the club can take card payments. You can see the plan here:",
      "",
      input.chargesUrl,
      ...signOff(input.clubName, input.productName),
    ].join("\n"),
  };
}

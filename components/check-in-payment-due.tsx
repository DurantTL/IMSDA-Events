import { CreditCard } from "lucide-react";
import { formatCents } from "@/modules/payments/format-cents";
import { inPersonCardQuote } from "@/modules/payments/in-person-card";

/**
 * Shown at check-in when a registration still owes money. Staff take card
 * payments in the Square app on their phones, so this gives them the exact
 * amount to key in (balance plus Square's in-person fee) and the code to type
 * into the Square note so finance can attach the payment afterwards.
 */
export function CheckInPaymentDue({
  balanceCents,
  confirmationCode,
  partySize,
  compact = false,
}: {
  balanceCents: number;
  confirmationCode: string;
  partySize: number;
  /** A short "Balance due" tag for a roster row; the Square-app steps are explained once above the roster and in the person's details. */
  compact?: boolean;
}) {
  const quote = inPersonCardQuote(balanceCents);
  if (!quote) return null;
  if (compact) {
    return (
      <span className="checkin-due-badge" role="note">
        <CreditCard aria-hidden="true" size={13} />
        <span>
          Balance due <b translate="no">{formatCents(quote.balanceCents)}</b>
          {partySize > 1 && <> · whole registration ({partySize})</>}
        </span>
      </span>
    );
  }
  return (
    <span className="checkin-payment-due" role="note">
      <CreditCard aria-hidden="true" size={14} />
      <span>
        <b>
          <span translate="no">{formatCents(quote.balanceCents)}</span> due
          {partySize > 1 && (
            <> for all {partySize} people on <span translate="no">{confirmationCode}</span></>
          )}
        </b>
        {" · "}Card in Square app: <b translate="no">{formatCents(quote.cardTotalCents)}</b>
        {" "}(includes <span translate="no">{formatCents(quote.cardFeeCents)}</span> card fee)
        {" · "}Cash or check: <span translate="no">{formatCents(quote.balanceCents)}</span>
        {" · "}Square note: <b translate="no">{confirmationCode}</b>
      </span>
    </span>
  );
}

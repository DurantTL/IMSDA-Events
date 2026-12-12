"use client";

import { ClubFormFillIn } from "@/components/club-form-fill-in";
import { ClubFormSectionTitle } from "@/components/club-form-section-title";
import { madeFormFeeCents } from "@/modules/club-made-forms/domain";
import type { PublicMadeForm } from "@/modules/club-made-forms/public";
import { canChargeByCard, clubCardFeeCents } from "@/modules/club-payments/charge-domain";
import { formatCents } from "@/modules/payments/format-cents";
import { Money } from "@/components/exact-value";
import type { RegistrationFormDefinition } from "@/modules/forms/definition";

/**
 * A club-made form's fill-in page (#2098) with its optional cost (#2100). A form with no fee is the plain fill-in, unchanged.
 * With a fee, a Cost section shows each price and a running total, and the button says "pay by card" when the club takes card
 * payment. The total here is the browser's own sum for display: it is never sent, and the server works the amount out again
 * from the answers it stores.
 */
export function ClubMadeFormFillIn({ definition, fee, sectionNotes, sensitiveFieldKeys, todayDate, token }: {
  definition: RegistrationFormDefinition;
  fee: PublicMadeForm["fee"];
  sectionNotes: Record<string, string[]>;
  sensitiveFieldKeys: string[];
  todayDate: string;
  token: string;
}) {
  return (
    <ClubFormFillIn
      costPanel={fee ? (answers) => {
        const total = madeFormFeeCents(fee.spec, fee.questions, answers);
        const byCard = fee.cardAvailable && canChargeByCard(total);
        return {
          submitLabel: byCard ? "Send answers and pay by card" : null,
          panel: (
            <fieldset className="public-manage-card form-stack" data-testid="made-form-fee">
              <ClubFormSectionTitle>Cost</ClubFormSectionTitle>
              <dl className="club-form-answers">
                {fee.lines.map((line, lineIndex) => (
                  <div key={`${lineIndex}-${line.label}`}>
                    <dt>{line.label}</dt>
                    <dd><Money cents={line.cents} /></dd>
                  </div>
                ))}
              </dl>
              <p aria-live="polite" data-testid="made-form-fee-total"><strong>Your total: <Money cents={total} /></strong></p>
              <p className="field-help">
                {byCard
                  ? `After you send your answers you can pay by card to the club${fee.payerPaysCardFee ? `. A card fee (about ${formatCents(clubCardFeeCents(total))}) is added at checkout` : ""}. The club works out the total again when you send.`
                  : fee.cardAvailable
                    ? "The club works out the total again when you send. Nothing is due by card for this total."
                    : "Card payment isn't available for this club. Pay the club's director directly; they will mark it paid. The club works out the total again when you send."}
              </p>
            </fieldset>
          ),
        };
      } : undefined}
      definition={definition}
      madeForm
      mode="link"
      sectionNotes={sectionNotes}
      sensitiveFieldKeys={sensitiveFieldKeys}
      todayDate={todayDate}
      token={token}
    />
  );
}

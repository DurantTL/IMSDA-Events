import "server-only";

import { getPrisma } from "@/lib/prisma";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubChargePayPath, CLUB_CHARGE_DESCRIPTION_MAX, payAvailability } from "@/modules/club-payments/charge-domain";
import { CARD_PAYMENTS_FEATURE_KEY, type ClubPaymentStatus } from "@/modules/club-payments/domain";
import { getSquareClubWebhookConfiguration } from "@/modules/club-payments/square-club-webhook-config";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";

/**
 * A club charge for a club-made form's reply (#2100). Club-made forms ask the club's own payment connection (#2093) and
 * checkout (#2094) to take the money, so nothing about paying lives here: this only decides whether a card option exists
 * and makes the one `FORM_REPLY` charge, tied to the reply and the club. The money goes to the club's connected account
 * and is counted by the signed webhook, exactly like any other club charge; a refund follows #2095.
 *
 * This file never reads a club-made form table (those stay inside the club-made forms module, see its README). The one
 * caller creates the reply for the same club in the same transaction, just before asking for the charge.
 */

type Tx = Parameters<Parameters<ReturnType<typeof getPrisma>["$transaction"]>[0]>[0];
/** What the availability test reads, so a transaction or the plain client both fit. */
type Reader = Pick<Tx, "clubPaymentConnection" | "clubOptionalFeature">;

/**
 * Whether a family may be offered card payment for this club right now: an approved connection with an account and a
 * location, the Card payments feature on, and the payment provider configured. The same test the pay page and the pay
 * route use (`payAvailability`), so the option never shows where paying would then be refused. Asked again at every submit.
 */
export async function clubCardPaymentAvailable(tx: Reader, organizationId: string): Promise<boolean> {
  const connection = await tx.clubPaymentConnection.findFirst({
    where: { organizationId, status: { not: "DISCONNECTED" } },
    select: { status: true, provider: true, providerAccountId: true, providerLocationId: true },
  });
  const feature = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: CARD_PAYMENTS_FEATURE_KEY } },
    select: { id: true },
  });
  const usable = connection?.provider === "SQUARE" && connection.providerAccountId && connection.providerLocationId ? connection : null;
  return payAvailability({
    chargeStatus: "OPEN",
    connectionStatus: (usable?.status ?? null) as ClubPaymentStatus | null,
    featureOn: feature !== null,
    squareConfigured: getSquareOAuthConfiguration().configured && getSquareClubWebhookConfiguration().configured,
  }).available;
}

/**
 * Makes the charge for one reply, inside the caller's transaction. A reply has at most one charge (`formReplyId` is unique, and
 * the database refuses a reply that does not exist). Returns the private pay path, shown once to the
 * family who just answered: only its SHA-256 is stored. Audit: ids and the amount, never the form's text or an answer.
 */
export async function createFormReplyCharge(
  tx: Tx,
  input: { organizationId: string; replyId: string; rosterMemberId: string | null; formName: string; amountCents: number; payerPaysCardFee: boolean },
): Promise<{ chargeId: string; payPath: string }> {
  const token = createOpaqueToken();
  const charge = await tx.clubCharge.create({
    data: {
      organizationId: input.organizationId,
      rosterMemberId: input.rosterMemberId,
      description: input.formName.slice(0, CLUB_CHARGE_DESCRIPTION_MAX),
      amountCents: input.amountCents,
      payerPaysCardFee: input.payerPaysCardFee,
      sourceKind: "FORM_REPLY",
      formReplyId: input.replyId,
      payTokenHash: hashOpaqueToken(token),
    },
    select: { id: true },
  });
  await writeAuditLog({
    action: "CLUB_CHARGE_CREATED",
    entityType: "ClubCharge",
    entityId: charge.id,
    summary: "Made a club charge for a club-made form reply.",
    metadata: { organizationId: input.organizationId, chargeId: charge.id, replyId: input.replyId, sourceKind: "FORM_REPLY", amountCents: input.amountCents, payerPaysCardFee: input.payerPaysCardFee },
  }, tx);
  return { chargeId: charge.id, payPath: clubChargePayPath(token) };
}

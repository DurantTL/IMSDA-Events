import "server-only";

import { createHash } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { getSquareConfiguration, type SquareRuntimeConfiguration } from "@/modules/payments/square-config";
import { parseSquareWebhookEvent } from "@/modules/payments/square-domain";
import { getSquareRefund } from "@/modules/payments/square-http";
import { matchSquareRefund, processSquareWebhook, refundNeedsReviewReason } from "@/modules/payments/square-repository";

/**
 * Records Square refunds whose notice was stored as ignored because no payment matched it at the time. Only the refund
 * id is stored with such a notice, so the refund is read again from Square and then goes through the webhook's own
 * rules. Without `apply` nothing is written. Running it again records nothing twice. No email is queued. A payment that
 * already shows a refund under another reference is listed as NEEDS_REVIEW and written only when a person names that
 * Square refund id in `reviewed`.
 */
export type IgnoredSquareRefundOutcome = {
  providerRefundId: string;
  outcome: "WOULD_RECORD" | "RECORDED" | "ALREADY_RECORDED" | "NOT_COMPLETED" | "NOT_MATCHED" | "NEEDS_REVIEW" | "NOT_AT_SQUARE" | "UNREACHABLE" | "FAILED";
  amountCents?: number;
  confirmationCode?: string;
  reason?: string;
  existingRefunds?: Array<{ amountCents: number; reference: string | null }>;
};

type Options = { apply?: boolean; reviewed?: readonly string[]; configuration?: SquareRuntimeConfiguration; fetcher?: typeof fetch };

export async function recordIgnoredSquareRefunds(options: Options = {}): Promise<IgnoredSquareRefundOutcome[]> {
  const configuration = options.configuration ?? getSquareConfiguration();
  const prisma = getPrisma();
  const notices = await prisma.squareWebhookEvent.findMany({
    where: {
      status: "IGNORED",
      eventType: { in: ["refund.created", "refund.updated"] },
      OR: [
        // The product name in the reason follows the branding setting, so only its fixed ending is matched.
        { reason: { endsWith: "Square payment matches this provider refund." } },
        { reason: refundNeedsReviewReason },
      ],
      objectId: { not: null },
    },
    orderBy: { occurredAt: "asc" },
    select: { objectId: true },
  });
  const outcomes: IgnoredSquareRefundOutcome[] = [];
  for (const providerRefundId of new Set(notices.flatMap((notice) => notice.objectId ? [notice.objectId] : []))) {
    try {
      outcomes.push(await recordOne(providerRefundId, configuration, options));
    } catch (error) {
      // One refund that cannot be handled never hides what happened to the others.
      outcomes.push({ providerRefundId, outcome: "FAILED", reason: errorCode(error) });
    }
  }
  return outcomes;
}

/** A code safe to print: never a database or provider message. */
function errorCode(error: unknown) {
  const details = error && typeof error === "object" ? error as { providerCode?: unknown; code?: unknown } : {};
  // Square's own code says more than ours when it gave one.
  const code = details.providerCode ?? details.code;
  if (typeof code === "string" && code) return code;
  return error instanceof Error ? error.name : "UNKNOWN";
}

async function recordOne(
  providerRefundId: string,
  configuration: SquareRuntimeConfiguration,
  options: Options,
): Promise<IgnoredSquareRefundOutcome> {
  const prisma = getPrisma();
  const recorded = await prisma.refund.findFirst({ where: { externalReference: providerRefundId }, select: { id: true } });
  if (recorded) return { providerRefundId, outcome: "ALREADY_RECORDED" };
  let event;
  try {
    const refund = await getSquareRefund(configuration, providerRefundId, options.fetcher);
    if (!refund) return { providerRefundId, outcome: "NOT_AT_SQUARE" };
    event = parseSquareWebhookEvent({
      event_id: `recorded-later:${providerRefundId}:${Date.now()}`,
      type: "refund.updated",
      ...(typeof refund.updated_at === "string" ? { created_at: refund.updated_at } : {}),
      data: { object: { refund } },
    });
  } catch (error) {
    return { providerRefundId, outcome: "UNREACHABLE", reason: errorCode(error) };
  }
  const providerRefund = event.refund!;
  const amountCents = providerRefund.amount_money.amount;
  if (providerRefund.status !== "COMPLETED") return { providerRefundId, outcome: "NOT_COMPLETED", amountCents };
  const reviewed = options.reviewed?.includes(providerRefundId) ?? false;
  const match = await matchSquareRefund(prisma, providerRefund, configuration, { reviewed });
  if (match.ignoredReason !== null) {
    return {
      providerRefundId,
      amountCents,
      reason: match.ignoredReason,
      ...("reviewRefunds" in match && match.reviewRefunds
        ? {
            outcome: "NEEDS_REVIEW" as const,
            existingRefunds: match.reviewRefunds.map((refund) => ({ amountCents: Math.round(Number(refund.amount) * 100), reference: refund.externalReference })),
          }
        : { outcome: "NOT_MATCHED" as const }),
    };
  }
  const found = { providerRefundId, amountCents, confirmationCode: match.payment.registration.confirmationCode };
  if (!options.apply) return { ...found, outcome: "WOULD_RECORD" };
  const result = await processSquareWebhook(
    event,
    createHash("sha256").update(JSON.stringify(providerRefund)).digest("hex"),
    { configuration, recordedLater: true, reviewed },
  );
  return { ...found, outcome: result.status === "PROCESSED" ? "RECORDED" : "NOT_MATCHED" };
}

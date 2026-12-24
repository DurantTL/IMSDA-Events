import "server-only";

import { createHash } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { getSquareConfiguration, type SquareRuntimeConfiguration } from "@/modules/payments/square-config";
import { parseSquareWebhookEvent } from "@/modules/payments/square-domain";
import { getSquareRefund } from "@/modules/payments/square-http";
import { matchSquareRefund, processSquareWebhook } from "@/modules/payments/square-repository";

/**
 * Records Square refunds whose notice was stored as ignored because no payment matched it at the time. Only the refund
 * id is stored with such a notice, so the refund is read again from Square and then goes through the webhook's own
 * rules. Without `apply` nothing is written. Running it again records nothing twice. No email is queued.
 */
export type IgnoredSquareRefundOutcome = {
  providerRefundId: string;
  outcome: "WOULD_RECORD" | "RECORDED" | "ALREADY_RECORDED" | "NOT_COMPLETED" | "NOT_MATCHED" | "NOT_AT_SQUARE" | "UNREACHABLE";
  amountCents?: number;
  confirmationCode?: string;
  reason?: string;
};

export async function recordIgnoredSquareRefunds(
  options: { apply?: boolean; configuration?: SquareRuntimeConfiguration; fetcher?: typeof fetch } = {},
): Promise<IgnoredSquareRefundOutcome[]> {
  const configuration = options.configuration ?? getSquareConfiguration();
  const prisma = getPrisma();
  const notices = await prisma.squareWebhookEvent.findMany({
    where: {
      status: "IGNORED",
      eventType: { in: ["refund.created", "refund.updated"] },
      // The product name in the reason follows the branding setting, so only its fixed ending is matched.
      reason: { endsWith: "Square payment matches this provider refund." },
      objectId: { not: null },
    },
    orderBy: { occurredAt: "asc" },
    select: { objectId: true },
  });
  const outcomes: IgnoredSquareRefundOutcome[] = [];
  for (const providerRefundId of new Set(notices.flatMap((notice) => notice.objectId ? [notice.objectId] : []))) {
    const recorded = await prisma.refund.findFirst({ where: { externalReference: providerRefundId }, select: { id: true } });
    if (recorded) {
      outcomes.push({ providerRefundId, outcome: "ALREADY_RECORDED" });
      continue;
    }
    let event;
    try {
      const refund = await getSquareRefund(configuration, providerRefundId, options.fetcher);
      if (!refund) {
        outcomes.push({ providerRefundId, outcome: "NOT_AT_SQUARE" });
        continue;
      }
      event = parseSquareWebhookEvent({
        event_id: `recorded-later:${providerRefundId}:${Date.now()}`,
        type: "refund.updated",
        ...(typeof refund.updated_at === "string" ? { created_at: refund.updated_at } : {}),
        data: { object: { refund } },
      });
    } catch {
      outcomes.push({ providerRefundId, outcome: "UNREACHABLE" });
      continue;
    }
    const providerRefund = event.refund!;
    const amountCents = providerRefund.amount_money.amount;
    if (providerRefund.status !== "COMPLETED") {
      outcomes.push({ providerRefundId, outcome: "NOT_COMPLETED", amountCents });
      continue;
    }
    const match = await matchSquareRefund(prisma, providerRefund, configuration);
    if (match.ignoredReason !== null) {
      outcomes.push({ providerRefundId, outcome: "NOT_MATCHED", amountCents, reason: match.ignoredReason });
      continue;
    }
    const found = { providerRefundId, amountCents, confirmationCode: match.payment.registration.confirmationCode };
    if (!options.apply) {
      outcomes.push({ ...found, outcome: "WOULD_RECORD" });
      continue;
    }
    const result = await processSquareWebhook(
      event,
      createHash("sha256").update(JSON.stringify(providerRefund)).digest("hex"),
      { configuration, recordedLater: true },
    );
    outcomes.push({ ...found, outcome: result.status === "PROCESSED" ? "RECORDED" : "NOT_MATCHED" });
  }
  return outcomes;
}

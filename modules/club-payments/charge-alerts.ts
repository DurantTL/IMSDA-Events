import "server-only";

import { logWarn } from "@/lib/logger";
import { dispatchAlerts } from "@/modules/operations/alerting";
import { ONCE_ONLY_REPEAT_MINUTES } from "@/modules/operations/discord-alerts-domain";

/**
 * Raises the staff alert for a club card payment (#2094) or refund (#2095) that happened at the provider but could not be applied.
 * One alert key, ids in the log.
 */
export async function alertClubPaymentNeedsReview(review: { attemptId: string; reason: string }): Promise<void> {
  logWarn("A club card payment needs review", { attemptId: review.attemptId, reason: review.reason });
  await dispatchAlerts([{
    key: "system.club-payments.needs-review",
    severity: "URGENT",
    group: "site-health",
    summary: "One or more club card payments need a human look",
    detail: "A club card payment or refund happened at the provider but could not be applied, or an automatic charge got no answer. Check the server log for every attempt id under the warning \"A club card payment needs review\", and look at each one in the club's own payment account.",
  }]).catch(() => undefined);
}

/**
 * A completed refund that still names no payment of ours after the provider has retried for a while. One alert per refund
 * id (the alert key carries it), sent once: the key sits outside the `system.` keys the alert scan closes, and it is never repeated.
 */
export async function alertClubRefundNeedsReview(refundId: string): Promise<void> {
  logWarn("A club card refund could not be matched to a payment", { refundId });
  await dispatchAlerts([{
    key: `club-payments.refund-needs-review:${refundId.slice(0, 80)}`,
    severity: "URGENT",
    group: "site-health",
    summary: "A club card refund could not be matched",
    detail: "A club card refund happened at the provider but its payment has not been applied yet. Its refund id is in the server log under the warning \"A club card refund could not be matched to a payment\". Look at it in the club's own payment account.",
  }], { repeatMinutes: ONCE_ONLY_REPEAT_MINUTES }).catch(() => undefined);
}

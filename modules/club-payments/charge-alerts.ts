import "server-only";

import { logWarn } from "@/lib/logger";
import { dispatchAlerts } from "@/modules/operations/alerting";

/**
 * Raises the staff alert for a club card payment that was paid at the provider but could not be applied (#2094).
 * One alert key, ids in the log.
 */
export async function alertClubPaymentNeedsReview(review: { attemptId: string; reason: string }): Promise<void> {
  logWarn("A club card payment needs review", { attemptId: review.attemptId, reason: review.reason });
  await dispatchAlerts([{
    key: "system.club-payments.needs-review",
    severity: "URGENT",
    summary: "A club card payment needs a human look",
    detail: "A club card payment was paid at the provider but could not be applied. Staff can find it on the club payment attempt list and in the logs, then look at it in the club's own payment account.",
  }]).catch(() => undefined);
}

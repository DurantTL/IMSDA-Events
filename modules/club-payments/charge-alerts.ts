import "server-only";

import { logWarn } from "@/lib/logger";
import { dispatchAlerts } from "@/modules/operations/alerting";

/**
 * Raises the staff alert for a club card payment (#2094) or refund (#2095) that happened at the provider but could not be applied.
 * One alert key, ids in the log.
 */
export async function alertClubPaymentNeedsReview(review: { attemptId: string; reason: string }): Promise<void> {
  logWarn("A club card payment needs review", { attemptId: review.attemptId, reason: review.reason });
  await dispatchAlerts([{
    key: "system.club-payments.needs-review",
    severity: "URGENT",
    summary: "A club card payment needs a human look",
    detail: "A club card payment or refund happened at the provider but could not be applied. Its attempt id is in the server log under the warning \"A club card payment needs review\". Look at it in the club's own payment account.",
  }]).catch(() => undefined);
}

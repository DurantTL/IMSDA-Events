import { beforeEach, describe, expect, it, vi } from "vitest";

/** The unmatched-refund alert (#2096): one alert per refund, sent once, and never cleared by the alert scan. Synthetic ids only. */
const dispatched = vi.hoisted(() => ({ calls: [] as { alerts: { key: string }[]; options: { repeatMinutes?: number } | undefined }[] }));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/operations/alerting", () => ({
  dispatchAlerts: async (alerts: { key: string }[], options?: { repeatMinutes?: number }) => { dispatched.calls.push({ alerts, options }); return { sent: [], suppressed: [], undelivered: [] }; },
}));

import { alertClubRefundNeedsReview } from "@/modules/club-payments/charge-alerts";
import { ALERT_KEY_PREFIX } from "@/modules/operations/alert-scan";
import { ONCE_ONLY_REPEAT_MINUTES } from "@/modules/operations/discord-alerts-domain";

beforeEach(() => { dispatched.calls.length = 0; });

describe("the unmatched club refund alert", () => {
  it("has a key of its own per refund, outside the keys the scan clears, and is never repeated", async () => {
    await alertClubRefundNeedsReview("re_synth_1");
    await alertClubRefundNeedsReview("re_synth_2");
    const keys = dispatched.calls.map((call) => call.alerts[0]!.key);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(key.startsWith(ALERT_KEY_PREFIX)).toBe(false);
    for (const call of dispatched.calls) expect(call.options?.repeatMinutes).toBe(ONCE_ONLY_REPEAT_MINUTES);
  });
});

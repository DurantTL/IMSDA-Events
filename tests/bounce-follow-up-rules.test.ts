import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const prisma = {
  emailAddressSuppression: { findMany: vi.fn() },
  messageOutbox: { findMany: vi.fn() },
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/logger", async () => ({ ...(await vi.importActual<typeof import("@/lib/logger")>("@/lib/logger")), logError: vi.fn() }));

import { loadClearedMessageIds } from "@/modules/communications/cleared-delivery-problems";
import { BOUNCE_SPIKE_THRESHOLD, isTestAddress } from "@/modules/communications/delivery-problems";
import { assessSystemSignals, type SystemAlertSignals } from "@/modules/operations/alert-scan";
import { buildOperationalHealth, type OperationalHealthSource } from "@/modules/operations/operational-health";
import { buildAttentionSummary, type AttentionSignals } from "@/modules/system-admin/attention-model";
import { failedEmailWheres } from "@/modules/system-admin/email-problem-filters";
import { buildHealthSignals } from "@/modules/system-admin/health-model";
import { toDashboardEventSource } from "@/modules/system-admin/repository";

/** Which delivery problems count, and how they are shown. Synthetic data only. */

const now = new Date("2026-12-26T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000);

describe("test addresses", () => {
  it.each([
    "a@example.com", "A@Example.ORG", "a@mail.example.net", "a@camp.test", "a@x.example", "a@x.invalid", "a@x.localhost", "a@localhost",
    "bounce@simulator.amazonses.com", "complaint@simulator.amazonses.com", "bounced@resend.dev", "delivered+one@resend.dev",
  ])("treats %s as a test", (email) => expect(isTestAddress(email)).toBe(true));

  it.each(["a@notexample.com", "a@example.com.org", "a@test.org", "a@amazonses.com", "a@church.org", "test@church.org"])(
    "keeps %s",
    (email) => expect(isTestAddress(email)).toBe(false),
  );

  it("leaves them out of both failed email reads", () => {
    for (const where of failedEmailWheres(now)) {
      expect(JSON.stringify(where.NOT)).toContain('"endsWith":"@example.com"');
    }
  });
});

describe("cleared addresses", () => {
  beforeEach(() => vi.resetAllMocks());

  it("clears problems up to the re-enable, not later ones", async () => {
    prisma.emailAddressSuppression.findMany.mockResolvedValue([{ normalizedEmail: "pat@church.org", reenabledAt: hoursAgo(5) }]);
    prisma.messageOutbox.findMany.mockResolvedValue([
      { id: "before", recipientEmail: "Pat@Church.org", providerStatusAt: hoursAgo(9), failedAt: null },
      { id: "after", recipientEmail: "pat@church.org", providerStatusAt: hoursAgo(1), failedAt: null },
      { id: "other", recipientEmail: "other@church.org", providerStatusAt: hoursAgo(9) },
      { id: "no-status", recipientEmail: "pat@church.org", providerStatusAt: null, failedAt: hoursAgo(9) },
    ]);
    expect(await loadClearedMessageIds(hoursAgo(48))).toEqual(["before"]);
    // Only bounces and spam marks are read, so a provider FAILED or a failure with no status is never cleared.
    expect(prisma.messageOutbox.findMany.mock.calls[0]![0].where.providerDeliveryStatus).toEqual({ in: ["BOUNCED", "COMPLAINED"] });
    for (const where of failedEmailWheres(now, undefined, ["before"])) expect(where.id).toEqual({ notIn: ["before"] });
  });

  it("clears nothing when the read fails", async () => {
    prisma.emailAddressSuppression.findMany.mockRejectedValue(new Error("down"));
    expect(await loadClearedMessageIds()).toEqual([]);
  });
});

const none = { total: 0, topEventId: null };
function health(emailFailed: AttentionSignals["emailFailed"]) {
  const attention = buildAttentionSummary({
    now, clubApplicationsWaiting: 0, pendingTeams: none, cancellationRequestsWaiting: none, staffInvitationApprovals: none,
    directoryReview: none, emailFailed, emailStuck: none, outboxSweep: "ok", scheduledEmailsOverdue: none, scheduledEmailsFailed: none,
    unreadableChecks: 0, unreadableKeys: [], directoryReviewTruncated: false,
  });
  return buildHealthSignals({ health: null, unresolvedAlertCount: 0, attention, readAt: now.toISOString() }).find((signal) => signal.key === "email-delivery")!;
}

describe("how bounces are shown", () => {
  it("is something to follow up when only bounces and spam marks", () => {
    const signal = health({ total: 2, topEventId: null, bounced: 2, recentBounced: 2 });
    expect(signal).toMatchObject({ state: "warn", label: "2 to follow up", href: "/admin/email#failed-email" });
  });

  it("stays a problem when the app could not send", () => {
    expect(health({ total: 3, topEventId: null, bounced: 2, recentBounced: 2 }).state).toBe("bad");
  });

  it("warns on a spike", () => {
    const signal = health({ total: BOUNCE_SPIKE_THRESHOLD, topEventId: null, bounced: BOUNCE_SPIKE_THRESHOLD, recentBounced: BOUNCE_SPIKE_THRESHOLD });
    expect(signal.state).toBe("bad");
    expect(signal.detail).toContain("in the last 24 hours");
  });

  it("raises the spike alert only at the threshold", () => {
    const signals: SystemAlertSignals = {
      outbox: { pending: 0, due: 0, processing: 0, failed: 0, oldestDueAgeMs: null, eventsWithDueMessages: 0, accountMessagesDue: 0 },
      failedMessages: 0, failedPayments: 0, stuckPayments: 0, oldestStuckPaymentMinutes: null,
    };
    expect(assessSystemSignals({ ...signals, recentBounces: BOUNCE_SPIKE_THRESHOLD - 1 })).toEqual([]);
    expect(assessSystemSignals({ ...signals, recentBounces: BOUNCE_SPIKE_THRESHOLD })).toMatchObject([
      { key: "system.outbox.bounce-spike", severity: "WATCH" },
    ]);
  });

  it("is a watch item in operational health until there is a spike", () => {
    const message = (id: number, reportedHoursAgo: number) => ({
      id: `m${id}`, registrationId: null, confirmationCode: null, templateKey: "EVENT_ANNOUNCEMENT", status: "FAILED",
      providerDeliveryStatus: "BOUNCED", providerStatusAt: hoursAgo(reportedHoursAgo), attemptCount: 1, availableAt: hoursAgo(2), createdAt: hoursAgo(2), updatedAt: hoursAgo(1), hasRetry: false,
    });
    const run = (count: number, reportedHoursAgo = 1) => buildOperationalHealth(
      { paymentAttempts: [], messages: Array.from({ length: count }, (_, id) => message(id, reportedHoursAgo)), importRuns: [], registrations: [], eventCapacity: null, forms: [], capacityUsage: [] } satisfies OperationalHealthSource,
      { finance: false, communications: true, imports: false, capacity: false },
      now,
    ).summary;
    expect(run(1)).toMatchObject({ urgent: 0, watch: 1 });
    expect(run(BOUNCE_SPIKE_THRESHOLD)).toMatchObject({ urgent: BOUNCE_SPIKE_THRESHOLD, watch: 0 });
    // Old reports on recently touched rows are not a spike.
    expect(run(BOUNCE_SPIKE_THRESHOLD, 30)).toMatchObject({ urgent: 0, watch: BOUNCE_SPIKE_THRESHOLD });
  });

  it("counts a spike as an exception on an event card", () => {
    const card = (count: number) => {
      const source = toDashboardEventSource({
        registrations: [], attendees: [], checkIns: [], memberships: [], registrationForms: [], waitlistEntries: [], importRuns: [],
        messageOutbox: Array.from({ length: count }, (_, id) => ({ id: `m${id}`, providerDeliveryStatus: "BOUNCED", providerStatusAt: new Date() })),
      } as unknown as Parameters<typeof toDashboardEventSource>[0]);
      return source.deliveryFollowUpCount;
    };
    expect(card(2)).toBe(2);
    expect(card(BOUNCE_SPIKE_THRESHOLD)).toBe(0);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  getServerEnv: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
  logInfo: vi.fn(),
  recordJobRun: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: dependencies.getPrisma }));
vi.mock("@/lib/env", () => ({ getServerEnv: dependencies.getServerEnv }));
vi.mock("@/lib/logger", () => ({
  logError: dependencies.logError,
  logWarn: dependencies.logWarn,
  logInfo: dependencies.logInfo,
}));
vi.mock("@/modules/operations/sweep-heartbeat-repository", () => ({ recordJobRun: dependencies.recordJobRun }));
vi.mock("@/lib/request-context", () => ({ currentCorrelationId: () => "corr-1" }));

import {
  dispatchAlerts,
  dispatchUnsuppressedAlert,
  isAlertDue,
  resolveAlertsExcept,
  type Alert,
} from "@/modules/operations/alerting";
import {
  ALERT_WINDOW_MINUTES,
  assessSystemSignals,
  type SystemAlertSignals,
} from "@/modules/operations/alert-scan";

const now = new Date("2026-07-24T12:00:00.000Z");

const urgent: Alert = {
  key: "system.outbox.backed-up",
  severity: "URGENT",
  summary: "Email delivery is falling behind",
  detail: "31 messages are due and undelivered",
};

function prismaFixture(existing: Record<string, unknown> | null = null) {
  const upserts: Array<Record<string, unknown>> = [];
  const prisma = {
    alertNotification: {
      findUnique: vi.fn(async ({ where }: { where: { key: string } }) => (where.key.startsWith("retry-hold.") ? null : existing)),
      upsert: vi.fn(async (query: Record<string, unknown>) => {
        upserts.push(query);
        return {};
      }),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 2 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
  };
  dependencies.getPrisma.mockReturnValue(prisma);
  return { prisma, upserts };
}

function okFetch() {
  return vi.fn(async () => new Response("ok", { status: 200 }));
}

beforeEach(() => {
  vi.clearAllMocks();
  dependencies.recordJobRun.mockResolvedValue(undefined);
  dependencies.getServerEnv.mockReturnValue({
    ALERT_WEBHOOK_URL: "https://hooks.test/imsda",
    ALERT_REPEAT_MINUTES: 60,
    APP_BASE_URL: "https://events.example.test",
  });
});

describe("the repeat window", () => {
  it("sends a condition that has never been reported", () => {
    expect(isAlertDue(null, now, 60)).toBe(true);
  });

  it("stays quiet until the window passes", () => {
    expect(isAlertDue(new Date(now.getTime() - 59 * 60_000), now, 60)).toBe(false);
    expect(isAlertDue(new Date(now.getTime() - 60 * 60_000), now, 60)).toBe(true);
  });
});

describe("dispatching", () => {
  it("posts an alert and records that it was sent", async () => {
    const { upserts } = prismaFixture(null);
    const fetchImpl = okFetch();

    const result = await dispatchAlerts([urgent], { now, fetchImpl });

    expect(result.sent).toEqual([urgent]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://hooks.test/imsda");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      severity: "URGENT",
      key: "system.outbox.backed-up",
      correlationId: "corr-1",
    });
    // Slack and Teams render `text`; everything else can read the fields.
    // The alert names the site by the host of its own address (APP_BASE_URL), never by an organization or product.
    expect(body.text).toContain("[URGENT] events.example.test: Email delivery is falling behind");
    expect(upserts).toHaveLength(1);
  });

  it("suppresses a condition it has already reported this hour", async () => {
    const { prisma } = prismaFixture({
      id: "alert-1",
      lastSentAt: new Date(now.getTime() - 10 * 60_000),
      resolvedAt: null,
    });
    const fetchImpl = okFetch();

    const result = await dispatchAlerts([urgent], { now, fetchImpl });

    expect(result.suppressed).toEqual([urgent]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(prisma.alertNotification.upsert).not.toHaveBeenCalled();
  });

  it("treats a resolved condition as new again", async () => {
    prismaFixture({
      id: "alert-1",
      lastSentAt: new Date(now.getTime() - 60_000),
      resolvedAt: new Date(now.getTime() - 30_000),
    });
    const fetchImpl = okFetch();

    expect((await dispatchAlerts([urgent], { now, fetchImpl })).sent).toEqual([urgent]);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("keeps a page it failed to deliver open, without marking it sent", async () => {
    const { upserts } = prismaFixture(null);
    const fetchImpl = vi.fn(async () => { throw new TypeError("unreachable"); });

    const result = await dispatchAlerts([urgent], { now, fetchImpl });

    // Marking it sent would let a dropped page mute the next hour.
    expect(result.undelivered).toEqual([urgent]);
    expect(result.sent).toEqual([]);
    expect(upserts.map((query) => (query.where as { key: string }).key)).toEqual([`retry-hold.${urgent.key}`, urgent.key]);
    expect(upserts[1]).toMatchObject({ create: { sendCount: 0 } });
    expect(dependencies.logWarn).toHaveBeenCalled();
  });

  it("still logs and keeps it open, but never as sent, with nowhere to send it", async () => {
    dependencies.getServerEnv.mockReturnValue({
      ALERT_WEBHOOK_URL: undefined,
      ALERT_REPEAT_MINUTES: 60,
    });
    const { upserts } = prismaFixture(null);

    const result = await dispatchAlerts([urgent], { now });

    // Nothing to deliver to, but the log line is what an aggregator matches on.
    expect(result).toEqual({ sent: [], suppressed: [], undelivered: [], noDestination: [urgent] });
    expect(dependencies.logError).toHaveBeenCalledWith(
      "ALERT Email delivery is falling behind",
      expect.anything(),
      expect.objectContaining({ alertKey: "system.outbox.backed-up", severity: "URGENT" }),
    );
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({ create: { sendCount: 0 }, update: { sendCount: 0 } });
  });

  it("sends a never-sent condition once a destination exists, without waiting out the window", async () => {
    const { upserts } = prismaFixture({ id: "a", lastSentAt: new Date(now.getTime() - 60_000), resolvedAt: null, sendCount: 0 });
    const fetchImpl = okFetch();

    const result = await dispatchAlerts([urgent], { now, fetchImpl });

    expect(result.sent).toEqual([urgent]);
    expect(upserts[0]).toMatchObject({ update: { sendCount: { increment: 1 } } });
    // It was already logged inside this window.
    expect(dependencies.logError).not.toHaveBeenCalled();
  });

  it("does not log or rewrite a never-sent condition again inside the window", async () => {
    dependencies.getServerEnv.mockReturnValue({ ALERT_WEBHOOK_URL: undefined, ALERT_REPEAT_MINUTES: 60 });
    const { upserts } = prismaFixture({ id: "a", lastSentAt: new Date(now.getTime() - 60_000), resolvedAt: null, sendCount: 0 });

    const result = await dispatchAlerts([urgent], { now });

    expect(result.noDestination).toEqual([urgent]);
    expect(upserts).toHaveLength(0);
    expect(dependencies.logError).not.toHaveBeenCalled();
  });

  it("leaves a sent row's count and time alone when there is nowhere to send it now", async () => {
    dependencies.getServerEnv.mockReturnValue({ ALERT_WEBHOOK_URL: undefined, ALERT_REPEAT_MINUTES: 60 });
    const { upserts } = prismaFixture({ id: "a", lastSentAt: new Date(now.getTime() - 2 * 60 * 60_000), resolvedAt: null, sendCount: 3 });

    const result = await dispatchAlerts([urgent], { now });

    expect(result.noDestination).toEqual([urgent]);
    expect(upserts).toHaveLength(0);
  });

  it("posts once when the same event arrives many times at once", async () => {
    prismaFixture(null);
    const fetchImpl = okFetch();

    const results = await Promise.all(Array.from({ length: 10 }, () => dispatchAlerts([urgent], { now, fetchImpl })));

    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(results.flatMap((result) => result.suppressed)).toHaveLength(9);
  });

  it("logs a watch-level alert as a warning rather than an error", async () => {
    prismaFixture(null);

    await dispatchAlerts([{ ...urgent, severity: "WATCH" }], { now, fetchImpl: okFetch() });

    expect(dependencies.logWarn).toHaveBeenCalled();
    expect(dependencies.logError).not.toHaveBeenCalled();
  });

  it("pages without suppression when there is no database to record it in", async () => {
    const fetchImpl = okFetch();

    await dispatchUnsuppressedAlert({
      key: "system.database.unavailable",
      severity: "URGENT",
      summary: "The database is unreachable",
    }, { fetchImpl });

    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(dependencies.getPrisma).not.toHaveBeenCalled();
  });

  it("clears conditions that are no longer true", async () => {
    const { prisma } = prismaFixture(null);

    expect(await resolveAlertsExcept(["system.payments.failed"], "system.", now)).toBe(2);
    expect(prisma.alertNotification.updateMany).toHaveBeenCalledWith({
      where: {
        key: { startsWith: "system.", notIn: ["system.payments.failed"] },
        resolvedAt: null,
      },
      data: { resolvedAt: now },
    });
  });
});

describe("what counts as an alert", () => {
  const quiet: SystemAlertSignals = {
    outbox: {
      pending: 1,
      due: 0,
      processing: 0,
      failed: 0,
      oldestDueAgeMs: null,
      eventsWithDueMessages: 0,
      accountMessagesDue: 0,
    },
    failedMessages: 0,
    failedPayments: 0,
    stuckPayments: 0,
    oldestStuckPaymentMinutes: null,
  };

  it("says nothing when everything is draining", () => {
    expect(assessSystemSignals(quiet)).toEqual([]);
  });

  it("pages when the queue is backed up", () => {
    const alerts = assessSystemSignals({
      ...quiet,
      outbox: { ...quiet.outbox, due: 40, oldestDueAgeMs: 45 * 60_000 },
    });

    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      key: "system.outbox.backed-up",
      severity: "URGENT",
    });
    expect(alerts[0].detail).toContain("due and undelivered");
  });

  it("pages on the first message that gives up entirely", () => {
    const alerts = assessSystemSignals({ ...quiet, failedMessages: 1 });

    expect(alerts[0]).toMatchObject({ key: "system.outbox.messages-failed" });
    expect(alerts[0].summary).toContain("1 message gave up");
    expect(alerts[0].context).toMatchObject({ windowMinutes: ALERT_WINDOW_MINUTES });
  });

  it("pages on a failed card payment", () => {
    const alerts = assessSystemSignals({ ...quiet, failedPayments: 2 });
    expect(alerts[0]).toMatchObject({ key: "system.payments.failed", severity: "URGENT" });
    expect(alerts[0].summary).toContain("2 card payments failed");
  });

  it("pages when a payment never reaches a result, which is the missing webhook", () => {
    const alerts = assessSystemSignals({
      ...quiet,
      stuckPayments: 1,
      oldestStuckPaymentMinutes: 40,
    });

    expect(alerts[0]).toMatchObject({ key: "system.payments.stuck" });
    expect(alerts[0].detail).toContain("webhook is not arriving");
    expect(alerts[0].context).toMatchObject({ oldestStuckMinutes: 40 });
  });

  it("reports every condition that is true, not just the first", () => {
    const alerts = assessSystemSignals({
      ...quiet,
      outbox: { ...quiet.outbox, due: 40 },
      failedMessages: 3,
      failedPayments: 1,
      stuckPayments: 1,
      oldestStuckPaymentMinutes: 20,
    });

    expect(alerts.map((alert) => alert.key)).toEqual([
      "system.outbox.backed-up",
      "system.outbox.messages-failed",
      "system.payments.failed",
      "system.payments.stuck",
    ]);
  });
});

describe("recording alert webhook deliveries (#1377)", () => {
  it("records a delivered alert as SUCCEEDED with the HTTP status and nothing else", async () => {
    prismaFixture();
    const result = await dispatchAlerts([urgent], { now, fetchImpl: okFetch() });
    expect(result.sent).toEqual([urgent]);
    expect(dependencies.recordJobRun).toHaveBeenCalledWith("alert-webhook-delivery", "SUCCEEDED", { outcome: "delivered", status: 200 });
  });

  it("records a refused delivery as FAILED with the status number, never the address or alert text", async () => {
    prismaFixture();
    const fetchImpl = vi.fn(async () => new Response("no", { status: 502 }));
    const result = await dispatchAlerts([urgent], { now, fetchImpl });
    expect(result.undelivered).toEqual([urgent]);
    expect(dependencies.recordJobRun).toHaveBeenCalledWith("alert-webhook-delivery", "FAILED", { outcome: "refused", status: 502 });
    const stored = JSON.stringify(dependencies.recordJobRun.mock.calls);
    expect(stored).not.toContain("hooks.test");
    expect(stored).not.toContain(urgent.key);
    expect(stored).not.toContain(urgent.summary);
    expect(stored).not.toContain("31 messages");
  });

  it("records an unreachable webhook as FAILED with no status", async () => {
    prismaFixture();
    const fetchImpl = vi.fn(async () => { throw new Error("connect refused"); });
    await dispatchAlerts([urgent], { now, fetchImpl });
    expect(dependencies.recordJobRun).toHaveBeenCalledWith("alert-webhook-delivery", "FAILED", { outcome: "unreachable", status: null });
  });

  it("records nothing when no webhook is set (nothing was attempted) or the alert was held back", async () => {
    prismaFixture();
    dependencies.getServerEnv.mockReturnValue({ ALERT_WEBHOOK_URL: undefined, ALERT_REPEAT_MINUTES: 60 });
    await dispatchAlerts([urgent], { now });
    prismaFixture({ lastSentAt: new Date(now.getTime() - 60_000), resolvedAt: null, id: "x" });
    dependencies.getServerEnv.mockReturnValue({ ALERT_WEBHOOK_URL: "https://hooks.test/imsda", ALERT_REPEAT_MINUTES: 60 });
    await dispatchAlerts([urgent], { now, fetchImpl: okFetch() });
    expect(dependencies.recordJobRun).not.toHaveBeenCalled();
  });

  it("returns the same result and records the alert when recording fails", async () => {
    const { upserts } = prismaFixture();
    dependencies.recordJobRun.mockRejectedValue(new Error("synthetic database fault"));
    const result = await dispatchAlerts([urgent], { now, fetchImpl: okFetch() });
    expect(result).toEqual({ sent: [urgent], suppressed: [], undelivered: [], noDestination: [] });
    expect(upserts).toHaveLength(1);
    expect(dependencies.logError).toHaveBeenCalledWith("Could not record the alert webhook delivery", expect.any(Error));

    const failedFetch = vi.fn(async () => new Response("no", { status: 500 }));
    const undelivered = await dispatchAlerts([urgent], { now, fetchImpl: failedFetch });
    expect(undelivered).toEqual({ sent: [], suppressed: [], undelivered: [urgent], noDestination: [] });
  });
});

describe("webhook-only detail (#1727)", () => {
  it("sends the webhook-only detail to the webhook but never to a log line", async () => {
    const fetchImpl = okFetch();
    const alert = { ...urgent, key: "club-teachers.require-back-on", webhookOnlyDetail: "Turned on by Sample Coordinator." };
    await dispatchUnsuppressedAlert(alert, { fetchImpl });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init.body)).toContain("Turned on by Sample Coordinator.");
    const logged = JSON.stringify([dependencies.logWarn.mock.calls, dependencies.logError.mock.calls, dependencies.logInfo.mock.calls]);
    expect(logged).not.toContain("Sample Coordinator");
  });

  it("keeps the log line free of it even when the webhook fails", async () => {
    const fetchImpl = vi.fn(async () => new Response("down", { status: 500 }));
    await dispatchUnsuppressedAlert({ ...urgent, key: "club-teachers.require-back-on", webhookOnlyDetail: "Turned on by Sample Coordinator." }, { fetchImpl });
    const logged = JSON.stringify([dependencies.logWarn.mock.calls, dependencies.logError.mock.calls, dependencies.logInfo.mock.calls]);
    expect(logged).not.toContain("Sample Coordinator");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// Warnings raised by one event (not by the alert scan): they reach Discord, and the scan never calls them fixed.
// Synthetic data only: the address below is made up.
const mocks = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  getServerEnv: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/lib/env", () => ({ getServerEnv: mocks.getServerEnv }));
vi.mock("@/lib/logger", () => ({ logError: mocks.logError, logWarn: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/lib/request-context", () => ({ currentCorrelationId: () => "corr-1", withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/operations/sweep-heartbeat-repository", () => ({ recordJobRun: vi.fn(async () => undefined) }));
vi.mock("@/modules/operations/backup-alerts", () => ({ readBackupAlerts: vi.fn(async () => ({ alerts: [], notices: [], keepPrefixes: [] })) }));
vi.mock("@/modules/communications/outbox-sweep", () => ({
  assessOutboxQueue: () => ({ status: "ok", reasons: [] }),
  getOutboxQueueSnapshot: async () => ({ due: 0, oldestDueAgeMs: null, accountMessagesDue: 0 }),
}));

import { sealSecret } from "@/lib/secret-box";
import { dispatchAlerts, type Alert } from "@/modules/operations/alerting";
import { assessSystemSignals, EVENT_ALERT_OPEN_HOURS, runAlertScan } from "@/modules/operations/alert-scan";
import { assessBackupAlerts, SCAN_OWNED_ALERT_KEYS } from "@/modules/operations/backup-alerts-domain";
import type { BackupStatus } from "@/modules/operations/backup-status";
import { alertClubPaymentNeedsReview, alertClubRefundNeedsReview } from "@/modules/club-payments/charge-alerts";

const ADDRESS = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789ABCD";
const now = new Date("2026-11-19T12:00:00.000Z");

type Row = { key: string; severity?: string; summary: string; lastSentAt: Date; resolvedAt: Date | null; sendCount: number };
type Where = {
  key?: string | { startsWith?: string; in?: string[]; notIn?: string[] };
  OR?: Where[];
  resolvedAt?: null;
  lastSentAt?: { lt: Date };
};

function matches(row: Row, where: Where): boolean {
  const key = where.key ?? {};
  if (typeof key === "string") return row.key === key;
  if (where.OR && !where.OR.some((part) => matches(row, part))) return false;
  if (key.startsWith && !row.key.startsWith(key.startsWith)) return false;
  if (key.in && !key.in.includes(row.key)) return false;
  if (key.notIn?.includes(row.key)) return false;
  if (where.resolvedAt === null && row.resolvedAt !== null) return false;
  if (where.lastSentAt && !(row.lastSentAt < where.lastSentAt.lt)) return false;
  return true;
}

function database() {
  const rows = new Map<string, Row>();
  const settings = { sealedDiscordWebhook: sealSecret(ADDRESS, "discord-alert-webhook"), updatedAt: now };
  const platformSettings = { findUnique: vi.fn(async () => settings), update: vi.fn(async () => settings) };
  const prisma = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ platformSettings }),
    platformSettings,
    messageOutbox: { count: vi.fn(async () => 0) },
    paymentAttempt: { count: vi.fn(async () => 0), findFirst: vi.fn(async () => null) },
    alertNotification: {
      findUnique: vi.fn(async ({ where }: { where: { key: string } }) => rows.get(where.key) ?? null),
      findMany: vi.fn(async ({ where }: { where: Where }) => [...rows.values()].filter((row) => matches(row, where))),
      updateMany: vi.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
        const found = [...rows.values()].filter((row) => matches(row, where));
        found.forEach((row) => Object.assign(row, data));
        return { count: found.length };
      }),
      upsert: vi.fn(async ({ where, create, update }: { where: { key: string }; create: Row; update: Record<string, unknown> }) => {
        const row = rows.get(where.key);
        if (!row) rows.set(where.key, { ...create, resolvedAt: null, sendCount: create.sendCount ?? 1 });
        else Object.assign(row, update, { sendCount: typeof update.sendCount === "number" ? update.sendCount : row.sendCount + 1 });
        return {};
      }),
      deleteMany: vi.fn(async ({ where }: { where: { key: string } }) => ({ count: rows.delete(where.key) ? 1 : 0 })),
    },
  };
  mocks.getPrisma.mockReturnValue(prisma);
  return { rows, settings: platformSettings };
}

const okFetch = () => vi.fn(async () => new Response(null, { status: 204 }));
const posted = (fetchImpl: ReturnType<typeof okFetch>) =>
  (fetchImpl.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => JSON.parse(String(init.body)).content as string);
const later = (hours: number) => new Date(now.getTime() + hours * 60 * 60 * 1000);

const rejected: Alert = { key: "system.payments.webhook-rejected", severity: "URGENT", group: "site-health", summary: "A synthetic notice was rejected" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  mocks.getServerEnv.mockReturnValue({
    SECRET_ENCRYPTION_KEY: "a-synthetic-sign-in-key-of-adequate-length",
    ALERT_WEBHOOK_URL: undefined,
    ALERT_REPEAT_MINUTES: 60,
  });
});

describe("club payment warnings reach Discord", () => {
  it("posts fixed words only, never the attempt or refund id", async () => {
    database();
    const fetchImpl = okFetch();
    vi.stubGlobal("fetch", fetchImpl);

    await alertClubPaymentNeedsReview({ attemptId: "attempt-synthetic-1", reason: "SYNTHETIC_REASON" });
    await alertClubRefundNeedsReview("refund-synthetic-1");

    const messages = posted(fetchImpl);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("One or more club card payments need a human look");
    expect(messages[1]).toContain("A club card refund could not be matched");
    expect(messages.join(" ")).not.toMatch(/synthetic-1|SYNTHETIC_REASON/);
  });
});

describe("the scan and event-raised warnings", () => {
  it("leaves a rejected-notice warning open, says nothing about it, and so does not repeat it inside the window", async () => {
    const db = database();
    const fetchImpl = okFetch();
    await dispatchAlerts([rejected], { now, fetchImpl });

    const result = await runAlertScan({ now: later(0.1), fetchImpl });
    await dispatchAlerts([rejected], { now: later(0.2), fetchImpl });

    expect(result.cleared).toBe(0);
    expect(db.rows.get(rejected.key)?.resolvedAt).toBeNull();
    expect(posted(fetchImpl)).toHaveLength(1);
  });

  it("closes it quietly after a day with nothing sent, so the next one is sent at once", async () => {
    const db = database();
    const fetchImpl = okFetch();
    await dispatchAlerts([rejected], { now, fetchImpl });

    await runAlertScan({ now: later(EVENT_ALERT_OPEN_HOURS + 1), fetchImpl });

    expect(db.rows.get(rejected.key)?.resolvedAt).not.toBeNull();
    expect(posted(fetchImpl)).toHaveLength(1);
    await dispatchAlerts([rejected], { now: later(EVENT_ALERT_OPEN_HOURS + 1.1), fetchImpl });
    expect(posted(fetchImpl)).toHaveLength(2);
  });

  it("still clears its own condition and says it is back to normal", async () => {
    const db = database();
    const fetchImpl = okFetch();
    await dispatchAlerts([{ ...rejected, key: "system.payments.failed" }], { now, fetchImpl });

    const result = await runAlertScan({ now: later(0.1), fetchImpl });

    expect(result.cleared).toBe(1);
    expect(db.rows.get("system.payments.failed")?.resolvedAt).not.toBeNull();
    expect(posted(fetchImpl)[1]).toContain("[Back to normal] No card payments have failed");
  });

  it("says no 'back to normal' for a condition that was never sent", async () => {
    const db = database();
    db.rows.set("system.payments.failed", { key: "system.payments.failed", summary: "s", lastSentAt: now, resolvedAt: null, sendCount: 0 });
    const fetchImpl = okFetch();

    await runAlertScan({ now: later(0.1), fetchImpl });

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("owns every condition the scan can raise", () => {
    const system = assessSystemSignals({
      outbox: { due: 40, oldestDueAgeMs: null, accountMessagesDue: 0 } as never,
      failedMessages: 1,
      failedPayments: 1,
      stuckPayments: 1,
      oldestStuckPaymentMinutes: 20,
    });
    const status = (over: Partial<BackupStatus>) => ({ stale: false, status: "ok", offsiteStopped: false, offsiteOk: true, lastRehearsalOk: true, rehearsalOverdue: false, ...over }) as BackupStatus;
    const backups = [
      ...assessBackupAlerts({ status: status({ stale: true, offsiteOk: false, lastRehearsalOk: false }), offsiteDatabase: "stale" }),
      ...assessBackupAlerts({ status: status({ status: "failing", rehearsalOverdue: true }), offsiteDatabase: null }),
    ];
    for (const alert of [...system, ...backups]) expect(SCAN_OWNED_ALERT_KEYS).toContain(alert.key);
  });
});

describe("an event-raised warning that cannot be delivered", () => {
  const refused = () => vi.fn(async () => new Response(null, { status: 429 }));
  const minutes = (count: number) => new Date(now.getTime() + count * 60_000);

  it("posts once for a burst of events one after another, and keeps an open row", async () => {
    const db = database();
    const fetchImpl = refused();

    for (let index = 0; index < 20; index += 1) await dispatchAlerts([rejected], { now: minutes(index / 10), fetchImpl });

    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(db.rows.get(rejected.key)).toMatchObject({ resolvedAt: null, sendCount: 0 });
  });

  it("is sent by a later scan with no new event, then left alone", async () => {
    const db = database();
    await dispatchAlerts([rejected], { now, fetchImpl: refused() });
    const fetchImpl = okFetch();

    const result = await runAlertScan({ now: minutes(5), fetchImpl });
    await runAlertScan({ now: minutes(10), fetchImpl });

    expect(result.sent.map((alert) => alert.key)).toEqual([rejected.key]);
    expect(posted(fetchImpl)).toHaveLength(1);
    expect(posted(fetchImpl)[0]).toContain(rejected.summary);
    expect(db.rows.get(rejected.key)).toMatchObject({ resolvedAt: null, sendCount: 1 });
    expect(db.rows.has(`retry-hold.${rejected.key}`)).toBe(false);
  });

  it("retries a failed repeat of a warning that was sent before", async () => {
    const db = database();
    await dispatchAlerts([rejected], { now, fetchImpl: okFetch() });
    await dispatchAlerts([rejected], { now: minutes(61), fetchImpl: refused() });
    expect(db.rows.get(rejected.key)).toMatchObject({ sendCount: 1, lastSentAt: now });
    const fetchImpl = okFetch();

    await runAlertScan({ now: minutes(66), fetchImpl });

    expect(posted(fetchImpl)).toHaveLength(1);
    expect(db.rows.get(rejected.key)?.sendCount).toBe(2);
  });
});

describe("retries are not new occurrences", () => {
  const alertLines = () => mocks.logError.mock.calls.filter(([message]) => String(message).startsWith("ALERT "));
  const noDiscord = () => {
    mocks.getServerEnv.mockReturnValue({ ALERT_WEBHOOK_URL: undefined, ALERT_REPEAT_MINUTES: 60 });
  };
  const sweeps = async (hours: number, fetchImpl: typeof fetch) => {
    for (let hour = 1; hour <= hours; hour += 1) await runAlertScan({ now: later(hour), fetchImpl });
  };

  it("closes an alert with no destination after a day of scans, with its time unchanged", async () => {
    const db = database();
    noDiscord();
    const fetchImpl = okFetch();
    const ungrouped: Alert = { key: rejected.key, severity: "URGENT", summary: rejected.summary };
    // A group whose Discord switch is off has nowhere to go either.
    const settings = await db.settings.findUnique();
    db.settings.findUnique.mockResolvedValue({ ...settings, discordAlertSiteHealth: false } as never);
    await dispatchAlerts([ungrouped], { now, fetchImpl });

    await sweeps(EVENT_ALERT_OPEN_HOURS - 1, fetchImpl);
    expect(db.rows.get(rejected.key)).toMatchObject({ resolvedAt: null, sendCount: 0, lastSentAt: now });
    await runAlertScan({ now: later(EVENT_ALERT_OPEN_HOURS + 1), fetchImpl });

    expect(db.rows.get(rejected.key)?.resolvedAt).not.toBeNull();
    expect(db.rows.get(rejected.key)?.lastSentAt).toEqual(now);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(alertLines()).toHaveLength(1);
  });

  it("logs a payment alert once on a site that only has Discord", async () => {
    database();
    const fetchImpl = okFetch();
    await dispatchAlerts([{ key: "payments.duplicate-charge.synthetic", severity: "URGENT", summary: "A synthetic duplicate" }], { now, fetchImpl });

    await sweeps(6, fetchImpl);

    expect(alertLines()).toHaveLength(1);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("posts to Discord once while the other webhook stays down", async () => {
    database();
    mocks.getServerEnv.mockReturnValue({
      SECRET_ENCRYPTION_KEY: "a-synthetic-sign-in-key-of-adequate-length",
      ALERT_WEBHOOK_URL: "https://alerts.example.test/hook",
      ALERT_REPEAT_MINUTES: 60,
    });
    const posts: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL) => {
      posts.push(String(url));
      return new Response(null, { status: String(url) === ADDRESS || String(url).startsWith("https://discord.com") ? 204 : 500 });
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchImpl);
    await alertClubRefundNeedsReview("re_synthetic");
    for (let minutes = 5; minutes <= 48 * 60; minutes += 5) {
      await runAlertScan({ now: new Date(Date.now() + minutes * 60_000), fetchImpl });
    }
    expect(posts.filter((url) => url.startsWith("https://discord.com"))).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("does not log a failing retry again", async () => {
    database();
    const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }));
    await dispatchAlerts([rejected], { now, fetchImpl });

    await sweeps(6, fetchImpl);

    expect(fetchImpl.mock.calls.length).toBeGreaterThan(1);
    expect(alertLines()).toHaveLength(1);
  });

  it("drops a leftover wait when a later send goes through", async () => {
    const db = database();
    await dispatchAlerts([rejected], { now, fetchImpl: vi.fn(async () => new Response(null, { status: 500 })) });
    db.rows.get(rejected.key)!.resolvedAt = now;

    await dispatchAlerts([rejected], { now: later(0.01), fetchImpl: okFetch() });

    expect(db.rows.has(`retry-hold.${rejected.key}`)).toBe(false);
  });
});

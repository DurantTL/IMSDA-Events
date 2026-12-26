import "server-only";

import { getPrisma } from "@/lib/prisma";
import {
  dispatchAlerts,
  resolveAlertsExceptWithDetails,
  resolveQuietEventAlerts,
  type Alert,
  type AlertDispatchResult,
  type AlertSeverity,
} from "@/modules/operations/alerting";
import {
  assessOutboxQueue,
  getOutboxQueueSnapshot,
  type OutboxQueueSnapshot,
} from "@/modules/communications/outbox-sweep";
import { PAYMENT_STUCK_AFTER_MINUTES } from "@/modules/operations/operational-health";
import { readBackupAlerts } from "@/modules/operations/backup-alerts";
import { BACKUP_ALERT_KEY_PREFIX, backToNormalSummary, SCAN_OWNED_ALERT_KEYS } from "@/modules/operations/backup-alerts-domain";
import { postToDiscord } from "@/modules/operations/discord-alert-settings";
import { discordGroupForAlertKey, ONCE_ONLY_REPEAT_MINUTES, RETRY_HOLD_KEY_PREFIX } from "@/modules/operations/discord-alerts-domain";
import { logWarn } from "@/lib/logger";
import { loadClearedMessageIds } from "@/modules/communications/cleared-delivery-problems";
import { BOUNCE_SPIKE_THRESHOLD, BOUNCE_SPIKE_WINDOW_HOURS, notBouncedWhere, notTestRecipientWhere } from "@/modules/communications/delivery-problems";
import { recipientProblemWhere } from "@/modules/system-admin/email-problem-filters";

/**
 * The scheduled read of every system-wide signal, turned into alerts.
 *
 * It runs at the end of the outbox sweep, which already runs every few minutes
 * in `docker-compose.yml`. One cron, one credential, and the sweep is exactly
 * the moment the queue's state is known.
 *
 * Per-event operational health (`modules/operations/repository.ts`) stays a page
 * someone reads. What is here is the subset nobody will be looking at when it
 * matters: delivery stopped, money stopped, the queue stopped draining.
 */

/** How far back a burst of failures counts as current. */
export const ALERT_WINDOW_MINUTES = 60;
/** Terminally failed messages in the window before it is urgent. */
export const FAILED_MESSAGE_ALERT_THRESHOLD = 1;
export const ALERT_KEY_PREFIX = "system.";
/** How long an event-raised alert stays open after it was last sent. */
export const EVENT_ALERT_OPEN_HOURS = 24;

/**
 * Event-raised alerts whose delivery has not gone through. The event may never happen again, so the scan tries them.
 * The stored row has no detail, so a fixed line stands in. Payment alerts have no Discord group and keep none.
 */
export async function readUndeliveredEventAlerts(): Promise<Alert[]> {
  const prisma = getPrisma().alertNotification;
  const open = await prisma.findMany({
    where: {
      resolvedAt: null,
      OR: [
        { key: { startsWith: ALERT_KEY_PREFIX, notIn: [...SCAN_OWNED_ALERT_KEYS] } },
        { key: { startsWith: "payments." } },
        { key: { startsWith: "club-payments." } },
      ],
    },
    select: { key: true, severity: true, summary: true, sendCount: true },
  });
  if (open.length === 0) return [];
  const holds = await prisma.findMany({ where: { key: { startsWith: RETRY_HOLD_KEY_PREFIX } }, select: { key: true } });
  const held = new Set(holds.map((row) => row.key));
  return open
    .filter((row) => row.sendCount === 0 || held.has(`${RETRY_HOLD_KEY_PREFIX}${row.key}`))
    .map((row) => ({
      key: row.key,
      severity: row.severity as AlertSeverity,
      summary: row.summary,
      detail: "This was raised earlier and could not be sent then.",
      ...(row.key.startsWith("payments.") ? {} : { group: "site-health" as const }),
    }));
}

export type SystemAlertSignals = {
  outbox: OutboxQueueSnapshot;
  failedMessages: number;
  /** Bounced or spam-marked in the spike window, leaving out test addresses and cleared ones. */
  recentBounces?: number;
  failedPayments: number;
  stuckPayments: number;
  oldestStuckPaymentMinutes: number | null;
};

/** Pure: signals in, alerts out. The thresholds live here and are testable. */
export function assessSystemSignals(signals: SystemAlertSignals): Alert[] {
  const alerts: Alert[] = [];
  const queue = assessOutboxQueue(signals.outbox);

  if (queue.status === "degraded") {
    alerts.push({
      key: `${ALERT_KEY_PREFIX}outbox.backed-up`,
      severity: "URGENT",
      group: "site-health",
      summary: "Email delivery is falling behind",
      detail: queue.reasons.join("; "),
      context: {
        due: signals.outbox.due,
        oldestDueAgeMinutes: signals.outbox.oldestDueAgeMs === null
          ? null
          : Math.round(signals.outbox.oldestDueAgeMs / 60000),
        accountMessagesDue: signals.outbox.accountMessagesDue,
      },
    });
  }

  if (signals.failedMessages >= FAILED_MESSAGE_ALERT_THRESHOLD) {
    alerts.push({
      key: `${ALERT_KEY_PREFIX}outbox.messages-failed`,
      severity: "URGENT",
      group: "site-health",
      summary: `${signals.failedMessages} message${signals.failedMessages === 1 ? "" : "s"} gave up after every retry`,
      detail: "Somebody did not receive a confirmation, a reminder, or an account link.",
      context: { failedMessages: signals.failedMessages, windowMinutes: ALERT_WINDOW_MINUTES },
    });
  }

  if ((signals.recentBounces ?? 0) >= BOUNCE_SPIKE_THRESHOLD) {
    alerts.push({
      key: `${ALERT_KEY_PREFIX}outbox.bounce-spike`,
      severity: "WATCH",
      group: "site-health",
      summary: `${signals.recentBounces} emails bounced or were marked as spam in ${BOUNCE_SPIKE_WINDOW_HOURS} hours`,
      detail: "Check the failed email list: a bad address list or a sender problem can cause this.",
      context: { recentBounces: signals.recentBounces ?? 0, windowHours: BOUNCE_SPIKE_WINDOW_HOURS },
    });
  }

  if (signals.failedPayments > 0) {
    alerts.push({
      key: `${ALERT_KEY_PREFIX}payments.failed`,
      severity: "URGENT",
      group: "site-health",
      summary: `${signals.failedPayments} card payment${signals.failedPayments === 1 ? "" : "s"} failed`,
      detail: "Check the payment attempts in Operational health before the registrant tries again.",
      context: { failedPayments: signals.failedPayments, windowMinutes: ALERT_WINDOW_MINUTES },
    });
  }

  if (signals.stuckPayments > 0) {
    alerts.push({
      key: `${ALERT_KEY_PREFIX}payments.stuck`,
      severity: "URGENT",
      group: "site-health",
      summary: `${signals.stuckPayments} card payment${signals.stuckPayments === 1 ? "" : "s"} never reached a result`,
      detail: `A payment left processing for more than ${PAYMENT_STUCK_AFTER_MINUTES} minutes usually means the provider webhook is not arriving.`,
      context: {
        stuckPayments: signals.stuckPayments,
        oldestStuckMinutes: signals.oldestStuckPaymentMinutes,
      },
    });
  }

  return alerts;
}

export async function readSystemSignals(now = new Date()): Promise<SystemAlertSignals> {
  const prisma = getPrisma();
  const windowStart = new Date(now.getTime() - ALERT_WINDOW_MINUTES * 60 * 1000);
  const stuckBefore = new Date(now.getTime() - PAYMENT_STUCK_AFTER_MINUTES * 60 * 1000);

  const spikeStart = new Date(now.getTime() - BOUNCE_SPIKE_WINDOW_HOURS * 60 * 60 * 1000);
  const clearedIds = await loadClearedMessageIds(spikeStart);

  const [outbox, failedMessages, recentBounces, failedPayments, stuckPayments, oldestStuck] = await Promise.all([
    getOutboxQueueSnapshot(now),
    prisma.messageOutbox.count({
      where: { status: "FAILED", failedAt: { gte: windowStart }, AND: [notBouncedWhere(), notTestRecipientWhere()] },
    }),
    prisma.messageOutbox.count({ where: recipientProblemWhere(spikeStart, clearedIds) }),
    prisma.paymentAttempt.count({
      where: { status: "FAILED", updatedAt: { gte: windowStart } },
    }),
    prisma.paymentAttempt.count({
      where: { status: { in: ["PROCESSING", "PENDING"] }, createdAt: { lte: stuckBefore } },
    }),
    prisma.paymentAttempt.findFirst({
      where: { status: { in: ["PROCESSING", "PENDING"] }, createdAt: { lte: stuckBefore } },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
  ]);

  return {
    outbox,
    failedMessages,
    recentBounces,
    failedPayments,
    stuckPayments,
    oldestStuckPaymentMinutes: oldestStuck
      ? Math.round((now.getTime() - oldestStuck.createdAt.getTime()) / 60000)
      : null,
  };
}

export type AlertScanResult = AlertDispatchResult & {
  signals: SystemAlertSignals;
  cleared: number;
};

export async function runAlertScan(
  options: { now?: Date; fetchImpl?: typeof fetch } = {},
): Promise<AlertScanResult> {
  const now = options.now ?? new Date();
  const signals = await readSystemSignals(now);
  // Backup problems are read separately: a failed read adds no alert and never stops the rest of the scan.
  const backups = await readBackupAlerts(now).catch((error) => {
    logWarn("The backup alerts could not be read.", { error: error instanceof Error ? error.name : typeof error });
    return { alerts: [] as Alert[], notices: [] as Alert[], keepPrefixes: [BACKUP_ALERT_KEY_PREFIX] };
  });
  const alerts = [...assessSystemSignals(signals), ...backups.alerts];

  // Conditions that are no longer true are cleared first, so a problem that
  // recurs after being fixed pages immediately instead of waiting out a window
  // that started while it was still broken.
  const { count: cleared, cleared: clearedAlerts } = await resolveAlertsExceptWithDetails(
    alerts.map((alert) => alert.key),
    ALERT_KEY_PREFIX,
    now,
    // A backup read that failed says nothing about whether the problem is gone: keep those alerts as they are.
    backups.keepPrefixes,
    SCAN_OWNED_ALERT_KEYS,
  );
  await resolveQuietEventAlerts(
    ALERT_KEY_PREFIX,
    SCAN_OWNED_ALERT_KEYS,
    new Date(now.getTime() - EVENT_ALERT_OPEN_HOURS * 60 * 60 * 1000),
    now,
  );
  const scanned = await dispatchAlerts(alerts, { now, fetchImpl: options.fetchImpl });
  const retried = await dispatchAlerts(await readUndeliveredEventAlerts(), { now, fetchImpl: options.fetchImpl, retry: true });
  const dispatched: AlertDispatchResult = {
    sent: [...scanned.sent, ...retried.sent],
    suppressed: [...scanned.suppressed, ...retried.suppressed],
    undelivered: [...scanned.undelivered, ...retried.undelivered],
    noDestination: [...scanned.noDestination, ...retried.noDestination],
  };
  // One-time notices (a restore check passed) are sent once each, never repeated.
  await dispatchAlerts(backups.notices, { now, fetchImpl: options.fetchImpl, repeatMinutes: ONCE_ONLY_REPEAT_MINUTES });
  // "Back to normal" goes to Discord only, in the group the condition belonged to. It never throws.
  for (const gone of clearedAlerts) {
    await postToDiscord(
      discordGroupForAlertKey(gone.key),
      { severity: "INFO", summary: backToNormalSummary(gone.key), backToNormal: true },
      { fetchImpl: options.fetchImpl, now },
    );
  }

  return { ...dispatched, signals, cleared };
}

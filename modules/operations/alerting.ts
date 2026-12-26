import "server-only";

import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { logError, logInfo, logWarn } from "@/lib/logger";
import { currentCorrelationId } from "@/lib/request-context";
import { recordJobRun } from "@/modules/operations/sweep-heartbeat-repository";
import { ALERT_WEBHOOK_DELIVERY_JOB } from "@/modules/operations/sweep-heartbeat";
import { alertSiteName } from "@/modules/operations/alert-site-name";
import { postToDiscord } from "@/modules/operations/discord-alert-settings";
import { DISCORD_PENDING_KEY_PREFIX, RETRY_HOLD_KEY_PREFIX, RETRY_HOLD_MINUTES } from "@/modules/operations/discord-alerts-domain";
import type { DiscordGroup } from "@/modules/operations/discord-alerts-domain";

/**
 * Something that watches the signals.
 *
 * The review's line was "a failed payment webhook still pages nobody": the
 * health endpoint, the outbox depth, and the payment attempt state were all
 * observable, and nothing looked at any of them. This dispatches an alert when
 * a condition is true, and — the part that decides whether alerting survives
 * contact with an operator — keeps quiet about a condition it has already
 * reported until the repeat window passes.
 *
 * Every alert is also written to the log at its severity, so a deployment with
 * no webhook configured still leaves a trail an aggregator can match on.
 */

/** `INFO` is a plain notice (a deploy went live, a restore check passed); it is logged at info level. */
export type AlertSeverity = "URGENT" | "WATCH" | "INFO";

export type Alert = {
  /**
   * Identifies the *condition*, not the occurrence: two runs that find the same
   * problem must produce the same key, or suppression cannot work.
   */
  key: string;
  severity: AlertSeverity;
  summary: string;
  detail?: string;
  /** Sent to the webhook only, never written to the log (for a name that staff need but a log line should not carry). */
  webhookOnlyDetail?: string;
  context?: Record<string, string | number | boolean | null>;
  /**
   * Which Discord group switch (#2048) this belongs to. Discord is an allow-list: an alert with no group is never sent
   * there (a payment alert carries identifiers). Set it only in code that builds fixed words or counts. A site-health
   * or ungrouped alert also goes to the `ALERT_WEBHOOK_URL` webhook, as before; the other groups are Discord only.
   * Discord is sent `severity`, `summary` and `detail` only, never `webhookOnlyDetail` or `context`.
   */
  group?: DiscordGroup;
};

export type AlertDispatchResult = {
  sent: Alert[];
  suppressed: Alert[];
  /** Delivery failed; the condition is kept open and tried again later. */
  undelivered: Alert[];
  /** No destination was there to try: kept as outstanding, never marked as sent. */
  noDestination: Alert[];
};

/** Keys being dispatched by this process right now, so a burst of the same event posts once. */
const inFlight = new Set<string>();

const WEBHOOK_TIMEOUT_MS = 5000;

/** What one webhook attempt came to: a fixed word and, when the server answered, its HTTP status number. Never the address. */
type WebhookDelivery = { delivered: boolean; attempted: boolean; status?: number | null };

export function isAlertDeliveryConfigured() {
  return Boolean(getServerEnv().ALERT_WEBHOOK_URL);
}

/** Pure: whether this condition is due to be reported again. */
export function isAlertDue(
  lastSentAt: Date | null,
  now: Date,
  repeatMinutes: number,
): boolean {
  if (!lastSentAt) return true;
  return now.getTime() - lastSentAt.getTime() >= repeatMinutes * 60 * 1000;
}

async function postToWebhook(
  alert: Alert,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<WebhookDelivery> {
  const url = getServerEnv().ALERT_WEBHOOK_URL;
  if (!url) return { delivered: false, attempted: false };

  const detail = [alert.detail, alert.webhookOnlyDetail].filter(Boolean).join(" ") || undefined;
  try {
    const response = await (options.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        // `text` is what Slack and Teams incoming webhooks render; the
        // structured fields are for anything else reading the same payload.
        text: `[${alert.severity}] ${alertSiteName(getServerEnv().APP_BASE_URL)}: ${alert.summary}${detail ? ` — ${detail}` : ""}`,
        severity: alert.severity,
        key: alert.key,
        summary: alert.summary,
        detail: detail ?? null,
        context: alert.context ?? {},
        correlationId: currentCorrelationId() ?? null,
        sentAt: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (!response.ok) {
      logWarn("An alert could not be delivered to the configured webhook.", {
        alertKey: alert.key,
        status: response.status,
      });
      return { delivered: false, attempted: true, status: response.status };
    }
    return { delivered: true, attempted: true, status: response.status };
  } catch (error) {
    logWarn("The alert webhook could not be reached.", {
      alertKey: alert.key,
      error: error instanceof Error ? error.name : typeof error,
    });
    return { delivered: false, attempted: true, status: null };
  }
}

/**
 * The System report (#1377) shows whether alerts reach their webhook. Counts and fixed words only: never the address,
 * the alert's key, summary or detail. Recording must never change what dispatching does, so a failure is logged and dropped.
 */
async function recordWebhookDelivery(delivery: WebhookDelivery) {
  try {
    const status = typeof delivery.status === "number" ? delivery.status : null;
    await recordJobRun(
      ALERT_WEBHOOK_DELIVERY_JOB,
      delivery.delivered ? "SUCCEEDED" : "FAILED",
      { outcome: delivery.delivered ? "delivered" : status === null ? "unreachable" : "refused", status },
    );
  } catch (error) {
    logError("Could not record the alert webhook delivery", error);
  }
}

function record(alert: Alert) {
  const fields = {
    alertKey: alert.key,
    severity: alert.severity,
    ...(alert.detail ? { detail: alert.detail } : {}),
    ...alert.context,
  };
  if (alert.severity === "INFO") {
    logInfo(`ALERT ${alert.summary}`, fields);
  } else if (alert.severity === "URGENT") {
    // Logged through logError so it lands on stderr with the request's
    // correlation id, without an error object to redact.
    logError(`ALERT ${alert.summary}`, new AlertConditionError(alert.detail ?? alert.summary), fields);
  } else {
    logWarn(`ALERT ${alert.summary}`, fields);
  }
}

/** Carries the operator-facing text into the logger's redaction allowance. */
export class AlertConditionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AlertConditionError";
  }
}

/** A dated note about an alert. Written already resolved, so it never counts as an open alert. */
async function writeMarker(key: string, summary: string, alert: Alert, now: Date) {
  try {
    await getPrisma().alertNotification.upsert({
      where: { key },
      update: { lastSentAt: now, resolvedAt: now },
      create: { key, severity: alert.severity, summary, firstSeenAt: now, lastSentAt: now, resolvedAt: now },
    });
  } catch (error) {
    logWarn("Could not remember an alert delivery attempt.", { error: error instanceof Error ? error.name : typeof error });
  }
}

/**
 * Sends what is due and records it. A condition whose delivery failed is kept
 * open but not marked as sent, and is tried again after a short wait rather
 * than treating a dropped page as a delivered one.
 */
export async function dispatchAlerts(
  alerts: readonly Alert[],
  options: {
    now?: Date;
    fetchImpl?: typeof fetch;
    repeatMinutes?: number;
    discordTimeoutMs?: number;
    /**
     * A later try of alerts already raised, not a new occurrence: nothing is logged again, and when there is nowhere
     * to send, the row is left as it is so that it can still close.
     */
    retry?: boolean;
  } = {},
): Promise<AlertDispatchResult> {
  const now = options.now ?? new Date();
  const repeatMinutes = options.repeatMinutes ?? getServerEnv().ALERT_REPEAT_MINUTES;
  const result: AlertDispatchResult = { sent: [], suppressed: [], undelivered: [], noDestination: [] };

  for (const alert of alerts) {
    if (inFlight.has(alert.key)) {
      result.suppressed.push(alert);
      continue;
    }
    inFlight.add(alert.key);
    try {
      await dispatchOne(alert, result, { ...options, now, repeatMinutes });
    } finally {
      inFlight.delete(alert.key);
    }
  }

  return result;
}

async function dispatchOne(
  alert: Alert,
  result: AlertDispatchResult,
  options: { now: Date; repeatMinutes: number; fetchImpl?: typeof fetch; discordTimeoutMs?: number; retry?: boolean },
) {
  const { now, repeatMinutes, retry = false } = options;
  const existing = await getPrisma().alertNotification.findUnique({
    where: { key: alert.key },
    select: { id: true, lastSentAt: true, resolvedAt: true, sendCount: true },
  });
  // A condition that had been resolved is new again.
  const open = existing && !existing.resolvedAt ? existing : null;
  // `sendCount` 0 is a condition that is recorded but was never sent (there was nowhere to send it). It is still
  // tried each time, so a destination added later gets it; the window only holds back the log line.
  const neverSent = open?.sendCount === 0;
  const windowPassed = isAlertDue(open?.lastSentAt ?? null, now, repeatMinutes);
  if (!windowPassed && !neverSent) {
    result.suppressed.push(alert);
    return;
  }

  const holdKey = `${RETRY_HOLD_KEY_PREFIX}${alert.key}`;
  const hold = open
    ? await getPrisma().alertNotification.findUnique({ where: { key: holdKey }, select: { lastSentAt: true } })
    : null;
  if (hold && !isAlertDue(hold.lastSentAt, now, Math.min(RETRY_HOLD_MINUTES, repeatMinutes))) {
    result.suppressed.push(alert);
    return;
  }

  const sentBefore = open !== null && open.sendCount !== 0;
  const toEnvWebhook = !alert.group || alert.group === "site-health";
  const webhook: WebhookDelivery = toEnvWebhook
    ? await postToWebhook(alert, { fetchImpl: options.fetchImpl })
    : { delivered: false, attempted: false };
  if (webhook.attempted) await recordWebhookDelivery(webhook);
  // Discord is an allow-list: only an alert whose code named a group (and built fixed words or counts) goes there.
  // An alert with no group (a payment alert, for one) carries identifiers and never goes to Discord.
  const pendingKey = `${DISCORD_PENDING_KEY_PREFIX}${alert.key}`;
  let discord: { attempted: boolean; delivered: boolean } = { attempted: false, delivered: false };
  let alreadyPosted = false;
  if (alert.group) {
    // A retry of an alert that Discord already got (because another destination failed) is not posted there again.
    const marker = await getPrisma().alertNotification.findUnique({ where: { key: pendingKey }, select: { lastSentAt: true } });
    // A retry never posts the same occurrence twice, however long the other destination stays down. A marker left
    // from before the row was last closed belongs to an earlier occurrence, so it does not count for a new one.
    alreadyPosted = Boolean(marker && open) && (retry || !isAlertDue(marker!.lastSentAt, now, repeatMinutes));
    if (!alreadyPosted) {
      discord = await postToDiscord(
        alert.group,
        { severity: alert.severity, summary: alert.summary, detail: alert.detail },
        { fetchImpl: options.fetchImpl, now, timeoutMs: options.discordTimeoutMs },
      );
    }
  }
  const tried = webhook.attempted || discord.attempted || alreadyPosted;
  // A condition already sent once is not logged again when there is nowhere left to send it.
  if (!retry && windowPassed && (tried || !sentBefore)) record(alert);

  const save = (sent: boolean) =>
    getPrisma().alertNotification.upsert({
      where: { key: alert.key },
      update: {
        severity: alert.severity,
        summary: alert.summary,
        lastSentAt: now,
        sendCount: sent ? { increment: 1 } : 0,
        resolvedAt: null,
      },
      create: {
        key: alert.key,
        severity: alert.severity,
        summary: alert.summary,
        firstSeenAt: now,
        lastSentAt: now,
        ...(sent ? {} : { sendCount: 0 }),
      },
    });

  // Each destination is judged on its own: the env webhook failing is retried, as before. A Discord failure is
  // retried only when nothing else delivered, so it never repeats a message the webhook already sent.
  const webhookFailed = webhook.attempted && !webhook.delivered;
  const discordOnlyFailed = discord.attempted && !discord.delivered && !webhook.delivered;
  if (webhookFailed || discordOnlyFailed) {
    if (discord.delivered) await writeMarker(pendingKey, "Posted to Discord, waiting on another destination", alert, now);
    await writeMarker(holdKey, "Delivery failed, waiting to try again", alert, now);
    // An open row keeps what it says about earlier sends; otherwise open one that was never sent.
    if (!open) await save(false);
    result.undelivered.push(alert);
    return;
  }
  if (alert.group) await getPrisma().alertNotification.deleteMany({ where: { key: pendingKey } });
  // Also one left from before the row was last closed, which would otherwise be taken for a pending retry.
  await getPrisma().alertNotification.deleteMany({ where: { key: holdKey } });

  if (!tried) {
    result.noDestination.push(alert);
    // Leave a sent row as it is, a row already noted inside this window (so the next log line is due on time),
    // and any row on a retry.
    if (retry || sentBefore || !windowPassed) return;
  }

  await save(tried);
  if (tried) result.sent.push(alert);
}

/**
 * Marks conditions that are no longer true as resolved, so the next occurrence
 * pages immediately instead of waiting out a repeat window that started while
 * the problem was still present.
 */
export async function resolveAlertsExcept(
  activeKeys: readonly string[],
  keyPrefix: string,
  now = new Date(),
) {
  return (await resolveAlertsExceptWithDetails(activeKeys, keyPrefix, now)).count;
}

/** Like `resolveAlertsExcept`, and also says which conditions cleared (key and summary), so "back to normal" can be said. */
export async function resolveAlertsExceptWithDetails(
  activeKeys: readonly string[],
  keyPrefix: string,
  now = new Date(),
  /** Keys under these prefixes are left as they are: their source could not be read, so "gone" is not known. */
  keepPrefixes: readonly string[] = [],
  /** When given, only these conditions can be cleared: the ones the caller checks itself. */
  ownedKeys?: readonly string[],
): Promise<{ count: number; cleared: { key: string; summary: string }[] }> {
  const where = {
    key: { startsWith: keyPrefix, notIn: [...activeKeys], ...(ownedKeys ? { in: [...ownedKeys] } : {}) },
    resolvedAt: null,
    ...(keepPrefixes.length ? { NOT: keepPrefixes.map((prefix) => ({ key: { startsWith: prefix } })) } : {}),
  };
  const prisma = getPrisma().alertNotification;
  const found = await prisma.findMany({ where, select: { key: true, summary: true, sendCount: true } });
  // A condition nobody was told about needs no "back to normal".
  const cleared = found.filter((row) => row.sendCount !== 0).map(({ key, summary }) => ({ key, summary }));
  const resolved = await prisma.updateMany({ where, data: { resolvedAt: now } });
  if (resolved.count > 0) {
    logInfo("Alert conditions cleared.", { cleared: resolved.count, keyPrefix });
  }
  return { count: resolved.count, cleared };
}

/**
 * Event-raised alerts (a rejected notice, say) have no condition the scan can check. They are closed quietly once
 * nothing has sent them since `quietSince`; no "back to normal" is said, because nothing showed it is.
 */
export async function resolveQuietEventAlerts(
  keyPrefix: string,
  checkedKeys: readonly string[],
  quietSince: Date,
  now = new Date(),
) {
  const resolved = await getPrisma().alertNotification.updateMany({
    where: { key: { startsWith: keyPrefix, notIn: [...checkedKeys] }, resolvedAt: null, lastSentAt: { lt: quietSince } },
    data: { resolvedAt: now },
  });
  return resolved.count;
}

/**
 * Pages about a condition with no database behind it — the database itself
 * being unreachable, most obviously. There is nowhere to record suppression, so
 * this always attempts delivery.
 */
export async function dispatchUnsuppressedAlert(
  alert: Alert,
  options: { fetchImpl?: typeof fetch } = {},
) {
  record(alert);
  return postToWebhook(alert, options);
}

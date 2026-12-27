import "server-only";

import { timingSafeEqual } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { processPendingMessages } from "@/modules/communications/messaging-repository";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { dispatchDueScheduledEmails, finalizeFinishedScheduledEmails } from "@/modules/communications/scheduled-email-repository";
import { logError } from "@/lib/logger";
import { notBouncedWhere, notTestRecipientWhere } from "@/modules/communications/delivery-problems";

/**
 * A message that fails its first attempt is rescheduled with backoff, and a
 * message stranded by a container restart mid-delivery keeps a stale lock. Both
 * were only ever picked up by a button in the staff Communications page, so
 * nothing recovered them unless a person happened to look. This sweep is the
 * scheduled caller that closes that gap.
 */

/** At most this many due scheduled batches are run by one sweep, and none is started after the budget is spent. */
export const SCHEDULED_DISPATCH_BATCH_LIMIT = 3;
export const SCHEDULED_DISPATCH_BUDGET_MS = 60_000;

/** Depth beyond which the queue is reported degraded. */
export const OUTBOX_DEPTH_ALERT_THRESHOLD = 25;
/** Age of the oldest due message beyond which the queue is reported degraded. */
export const OUTBOX_OLDEST_PENDING_ALERT_MS = 30 * 60 * 1000;

export type OutboxQueueSnapshot = {
  pending: number;
  due: number;
  processing: number;
  failed: number;
  oldestDueAgeMs: number | null;
  eventsWithDueMessages: number;
  /** Activation and password reset waiting to go out. These have no event. */
  accountMessagesDue: number;
};

export type OutboxQueueHealth = OutboxQueueSnapshot & {
  status: "ok" | "degraded";
  reasons: string[];
};

export type OutboxSweepResult = {
  sweptEventIds: string[];
  /** Null identifies the account queue, which belongs to no event. */
  skipped: Array<{ eventId: string | null; reason: string }>;
  sweptAccountMessages: boolean;
  snapshotBefore: OutboxQueueSnapshot;
  /**
   * Approved scheduled email batches (#177) that came due and were run before the queue was swept, so what they queued
   * is delivered in the same sweep. Counts only. The sweep only ever runs a batch a person already approved.
   */
  scheduledEmails: { due: number; queued: number; excluded: number; paused: number; failed: number };
};

/**
 * Pure: turns a snapshot into a readiness verdict. `/api/health` reported
 * healthy while email delivery was completely broken because it only checked
 * the app and `SELECT 1`.
 */
export function assessOutboxQueue(snapshot: OutboxQueueSnapshot): OutboxQueueHealth {
  const reasons: string[] = [];
  if (snapshot.due > OUTBOX_DEPTH_ALERT_THRESHOLD) {
    reasons.push(`${snapshot.due} messages are due and undelivered`);
  }
  if (
    snapshot.oldestDueAgeMs !== null
    && snapshot.oldestDueAgeMs > OUTBOX_OLDEST_PENDING_ALERT_MS
  ) {
    reasons.push(
      `the oldest due message has waited ${Math.round(snapshot.oldestDueAgeMs / 60000)} minutes`,
    );
  }
  return { ...snapshot, status: reasons.length === 0 ? "ok" : "degraded", reasons };
}

export async function getOutboxQueueSnapshot(now = new Date()): Promise<OutboxQueueSnapshot> {
  const prisma = getPrisma();
  // The System report test email (#1383) is one-shot and never swept, so it must not count as queue backlog.
  const real = { templateKey: { not: "SYSTEM_TEST_EMAIL" as const } };
  const dueWhere = { ...real, status: "PENDING" as const, availableAt: { lte: now } };

  const [pending, due, processing, failed, oldestDue, dueEvents, accountMessagesDue] =
    await Promise.all([
      prisma.messageOutbox.count({ where: { ...real, status: "PENDING" } }),
      prisma.messageOutbox.count({ where: dueWhere }),
      prisma.messageOutbox.count({ where: { ...real, status: "PROCESSING" } }),
      // "Gave up" means the app could not send it. A bounce is followed up on the failed email list instead.
      prisma.messageOutbox.count({ where: { ...real, status: "FAILED", AND: [notBouncedWhere(), notTestRecipientWhere()] } }),
      prisma.messageOutbox.findFirst({
        where: dueWhere,
        orderBy: { availableAt: "asc" },
        select: { availableAt: true },
      }),
      prisma.messageOutbox.groupBy({ by: ["eventId"], where: dueWhere }),
      prisma.messageOutbox.count({ where: { ...dueWhere, eventId: null } }),
    ]);

  return {
    pending,
    due,
    processing,
    failed,
    oldestDueAgeMs: oldestDue
      ? Math.max(0, now.getTime() - oldestDue.availableAt.getTime())
      : null,
    eventsWithDueMessages: dueEvents.filter((group) => group.eventId !== null).length,
    accountMessagesDue,
  };
}

export async function getOutboxQueueHealth(now = new Date()): Promise<OutboxQueueHealth> {
  return assessOutboxQueue(await getOutboxQueueSnapshot(now));
}

/**
 * Compares the presented credential in constant time. Returns false when no
 * token is configured, so the endpoint is never open by omission.
 */
export function isAuthorizedSweepRequest(request: Request): boolean {
  const configured = getServerEnv().OUTBOX_SWEEP_TOKEN;
  if (!configured) return false;

  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!presented) return false;

  const expectedBytes = Buffer.from(configured, "utf8");
  const presentedBytes = Buffer.from(presented, "utf8");
  if (expectedBytes.length !== presentedBytes.length) {
    // Still spend the comparison so length is not leaked by timing.
    timingSafeEqual(expectedBytes, expectedBytes);
    return false;
  }
  return timingSafeEqual(expectedBytes, presentedBytes);
}

/**
 * Runs the existing per-event processor for every event holding due messages.
 * One event's misconfiguration must not stop the others, so a failure is
 * recorded and the sweep continues.
 */
export async function sweepOutbox(
  options: { actorUserId?: string; now?: Date } = {},
): Promise<OutboxSweepResult> {
  const now = options.now ?? new Date();
  const scheduledEmails = { due: 0, queued: 0, excluded: 0, paused: 0, failed: 0 };
  const snapshotBefore = await getOutboxQueueSnapshot(now);

  const dueEvents = await getPrisma().messageOutbox.groupBy({
    by: ["eventId"],
    where: { status: "PENDING", availableAt: { lte: now } },
  });

  const sweptEventIds: string[] = [];
  const skipped: Array<{ eventId: string | null; reason: string }> = [];
  let sweptAccountMessages = false;

  for (const { eventId } of dueEvents) {
    // A null group is the account queue — activation and password reset, which
    // belong to no event and are delivered by their own processor.
    if (eventId === null) {
      try {
        await processAccountEmailQueue();
        sweptAccountMessages = true;
      } catch (error) {
        skipped.push({
          eventId: null,
          reason: error instanceof Error
            ? error.message
            : "The account email queue could not be processed.",
        });
      }
      continue;
    }
    try {
      await processPendingMessages(eventId, options.actorUserId);
      sweptEventIds.push(eventId);
    } catch (error) {
      skipped.push({
        eventId,
        reason: error instanceof Error ? error.message : "The queue could not be processed.",
      });
    }
  }

  // Approved scheduled batches that are due run AFTER the core queues above, so a large batch can never starve activation,
  // password reset or transactional email, and with a time budget and a small batch limit so it cannot time the sweep out.
  // What they queue is delivered by the next sweep (a local-capture event captures inline). Their failure never fails the sweep.
  try {
    const dispatched = await dispatchDueScheduledEmails({
      now: options.now ?? new Date(),
      limit: SCHEDULED_DISPATCH_BATCH_LIMIT,
      budgetMs: SCHEDULED_DISPATCH_BUDGET_MS,
    });
    scheduledEmails.due = dispatched.length;
    for (const entry of dispatched) {
      scheduledEmails.queued += entry.queued;
      scheduledEmails.excluded += entry.excluded;
      if (entry.outcome === "paused") scheduledEmails.paused += 1;
      if (entry.outcome === "failed") scheduledEmails.failed += 1;
    }
  } catch (error) {
    logError("Scheduled email dispatch failed during the outbox sweep", error);
  }

  // Batches whose messages have all left the queue are recorded as completed.
  await finalizeFinishedScheduledEmails(options.now ?? new Date()).catch((error: unknown) => {
    logError("Recording finished scheduled emails failed during the outbox sweep", error);
  });

  return { sweptEventIds, skipped, sweptAccountMessages, snapshotBefore, scheduledEmails };
}

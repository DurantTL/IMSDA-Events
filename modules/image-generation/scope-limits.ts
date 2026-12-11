import "server-only";

import { getPrisma } from "@/lib/prisma";

/**
 * Per-person and per-event shares of the monthly AI header image allowance. The shared monthly cap (Platform settings)
 * still applies to everyone together; these keep one editor, or one event, from using all of it. Counts come from the
 * audit rows the generator already writes (action EVENT_HEADER_IMAGES_GENERATED), so no new table is needed. Both
 * limits can be changed with the environment variables below and never exceed the shared cap.
 */

export const DEFAULT_PER_USER_MONTHLY_IMAGES = 8;
export const DEFAULT_PER_EVENT_MONTHLY_IMAGES = 12;
const GENERATED_ACTION = "EVENT_HEADER_IMAGES_GENERATED";
/** Audit rows are read from a window wide enough to cover any calendar month in any time zone. */
const LOOKBACK_DAYS = 40;

function positiveInteger(value: string | undefined, fallback: number) {
  const trimmed = value?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return parsed > 0 ? parsed : fallback;
}

export function getScopeLimits(source: Record<string, string | undefined> = process.env) {
  return {
    perUser: positiveInteger(source.AI_HEADER_PER_USER_MONTHLY_IMAGES, DEFAULT_PER_USER_MONTHLY_IMAGES),
    perEvent: positiveInteger(source.AI_HEADER_PER_EVENT_MONTHLY_IMAGES, DEFAULT_PER_EVENT_MONTHLY_IMAGES),
  };
}

export type ScopeDecision =
  | { ok: true }
  | { ok: false; scope: "user" | "event"; limit: number; left: number; message: string };

/** Pure decision: does this request fit within the person's and the event's share? */
export function evaluateScopeAllowance(input: {
  requested: number;
  userUsed: number;
  eventUsed: number;
  cap: number;
  limits?: { perUser: number; perEvent: number };
}): ScopeDecision {
  const limits = input.limits ?? getScopeLimits();
  const userLimit = Math.min(limits.perUser, input.cap);
  const eventLimit = Math.min(limits.perEvent, input.cap);
  const userLeft = Math.max(0, userLimit - input.userUsed);
  const eventLeft = Math.max(0, eventLimit - input.eventUsed);
  if (input.requested > userLeft) {
    return {
      ok: false,
      scope: "user",
      limit: userLimit,
      left: userLeft,
      message:
        userLeft === 0
          ? `You have used your share of ${userLimit} generated images this month. The rest is kept for other editors; try again next month or ask a system administrator.`
          : `You have ${userLeft} generated image${userLeft === 1 ? "" : "s"} left of your share this month. Ask for fewer options.`,
    };
  }
  if (input.requested > eventLeft) {
    return {
      ok: false,
      scope: "event",
      limit: eventLimit,
      left: eventLeft,
      message:
        eventLeft === 0
          ? `This event has used its share of ${eventLimit} generated images this month. The rest is kept for other events; try again next month or ask a system administrator.`
          : `This event has ${eventLeft} generated image${eventLeft === 1 ? "" : "s"} left of its share this month. Ask for fewer options.`,
    };
  }
  return { ok: true };
}

function sumGenerated(rows: Array<{ metadata: unknown }>, month: string) {
  let total = 0;
  for (const row of rows) {
    const metadata = row.metadata as { month?: unknown; generated?: unknown } | null;
    if (metadata?.month === month && typeof metadata.generated === "number" && metadata.generated > 0) {
      total += metadata.generated;
    }
  }
  return total;
}

/** Images this person, and this event, have already generated in the month. */
export async function getScopeUsage(input: { eventId: string; actorUserId: string; month: string; now?: Date }) {
  const since = new Date((input.now ?? new Date()).getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const prisma = getPrisma();
  const [userRows, eventRows] = await Promise.all([
    prisma.auditLog.findMany({
      where: { action: GENERATED_ACTION, actorUserId: input.actorUserId, createdAt: { gte: since } },
      select: { metadata: true },
    }),
    prisma.auditLog.findMany({
      where: { action: GENERATED_ACTION, eventId: input.eventId, createdAt: { gte: since } },
      select: { metadata: true },
    }),
  ]);
  return { userUsed: sumGenerated(userRows, input.month), eventUsed: sumGenerated(eventRows, input.month) };
}

/** The check the generator runs before it reserves anything from the shared allowance. */
export async function checkScopeAllowance(input: {
  eventId: string;
  actorUserId: string;
  requested: number;
  month: string;
  cap: number;
  now?: Date;
}): Promise<ScopeDecision> {
  const usage = await getScopeUsage(input);
  return evaluateScopeAllowance({ requested: input.requested, cap: input.cap, ...usage });
}

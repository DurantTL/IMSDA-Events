import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";

/**
 * Per-person and per-event shares of the monthly AI header image allowance. The shared monthly cap (Platform settings)
 * still applies to everyone together; these keep one editor, or one event, from using all of it. Counts come from the
 * audit rows the generator writes (action EVENT_HEADER_IMAGES_GENERATED), so no new table is needed. The row is written
 * before the provider is called, under a database lock for the person and the event, so requests at the same moment
 * cannot both pass when only one fits; once the pictures are made the row is updated to the number actually produced. Both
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
  | { ok: false; scope: "shared" | "user" | "event"; limit: number; left: number; message: string };

/** Pure decision: does this request fit within the person's and the event's share? */
export function evaluateScopeAllowance(input: {
  requested: number;
  userUsed: number;
  eventUsed: number;
  cap: number;
  /** Images left in the shared monthly allowance. When the request is larger than this, its message comes first. */
  sharedLeft?: number;
  limits?: { perUser: number; perEvent: number };
}): ScopeDecision {
  if (input.sharedLeft !== undefined && input.requested > input.sharedLeft) {
    const left = Math.max(0, input.sharedLeft);
    return {
      ok: false,
      scope: "shared",
      limit: input.cap,
      left,
      message:
        left === 0
          ? `This month's limit of ${input.cap} generated images has been reached. A system administrator can raise it in Platform settings.`
          : `Only ${left} generated image${left === 1 ? "" : "s"} left this month. Ask for fewer options.`,
    };
  }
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

type Db = Prisma.TransactionClient;

/** Images this person, and this event, have already generated (or have reserved) in the month. */
async function readScopeUsage(db: Db | ReturnType<typeof getPrisma>, input: { eventId: string; actorUserId: string; month: string; now?: Date }) {
  const since = new Date((input.now ?? new Date()).getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const userRows = await db.auditLog.findMany({
    where: { action: GENERATED_ACTION, actorUserId: input.actorUserId, createdAt: { gte: since } },
    select: { metadata: true },
  });
  const eventRows = await db.auditLog.findMany({
    where: { action: GENERATED_ACTION, eventId: input.eventId, createdAt: { gte: since } },
    select: { metadata: true },
  });
  return { userUsed: sumGenerated(userRows, input.month), eventUsed: sumGenerated(eventRows, input.month) };
}

export async function getScopeUsage(input: { eventId: string; actorUserId: string; month: string; now?: Date }) {
  return readScopeUsage(getPrisma(), input);
}

/** A read-only look at the shares, for display. The generator itself uses reserveScopedImages. */
export async function checkScopeAllowance(input: {
  eventId: string;
  actorUserId: string;
  requested: number;
  month: string;
  cap: number;
  sharedLeft?: number;
  now?: Date;
}): Promise<ScopeDecision> {
  const usage = await getScopeUsage(input);
  return evaluateScopeAllowance({ requested: input.requested, cap: input.cap, sharedLeft: input.sharedLeft, ...usage });
}

export type ScopeReservation = { ok: true; auditId: string } | { ok: false; decision: Extract<ScopeDecision, { ok: false }> };

/**
 * Checks the shares and records the request in one step. Both locks are taken in a fixed order, so two requests for
 * the same person or event line up one behind the other. If the record cannot be written the request is refused.
 */
export async function reserveScopedImages(input: {
  eventId: string;
  actorUserId: string;
  requested: number;
  month: string;
  cap: number;
  sharedLeft?: number;
  metadata: Record<string, Prisma.InputJsonValue>;
  now?: Date;
}): Promise<ScopeReservation> {
  return getPrisma().$transaction(async (tx) => {
    const keys = [`ai-header:${input.month}:user:${input.actorUserId}`, `ai-header:${input.month}:event:${input.eventId}`].sort();
    for (const key of keys) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    }
    const usage = await readScopeUsage(tx, input);
    const decision = evaluateScopeAllowance({ requested: input.requested, cap: input.cap, sharedLeft: input.sharedLeft, ...usage });
    if (!decision.ok) return { ok: false as const, decision };
    const row = await writeAuditLog(
      {
        eventId: input.eventId,
        actorUserId: input.actorUserId,
        action: GENERATED_ACTION,
        entityType: "Event",
        entityId: input.eventId,
        summary: `Reserved ${input.requested} header image option${input.requested === 1 ? "" : "s"}.`,
        metadata: { ...input.metadata, month: input.month, requested: input.requested, generated: input.requested, pending: true },
      },
      tx,
    );
    return { ok: true as const, auditId: row.id };
  });
}

/** Sets the reserved row to the number of pictures actually made (0 when the request failed). */
export async function settleScopeReservation(
  auditId: string,
  generated: number,
  metadata: Record<string, Prisma.InputJsonValue>,
): Promise<void> {
  await getPrisma().auditLog.update({
    where: { id: auditId },
    data: {
      summary: `Generated ${generated} header image option${generated === 1 ? "" : "s"}.`,
      metadata: { ...metadata, generated, pending: false },
    },
  });
}

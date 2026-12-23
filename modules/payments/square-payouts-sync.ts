import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { getSquareConfiguration } from "@/modules/payments/square-config";
import type { SquareRuntimeConfiguration } from "@/modules/payments/square-config-domain";
import { SquareAdapterError, type Fetcher } from "@/modules/payments/square-http";
import { listSquarePayoutLines, listSquarePayouts, type SquarePayoutHeader } from "@/modules/payments/square-payouts-http";

/**
 * Keeps a copy of the conference's Square payouts (#2340). Reads Square only, and writes only the three payout tables:
 * no payment, balance or total is touched. Safe to run again at any time.
 */

const day = 24 * 60 * 60 * 1000;
/** How long between automatic reads, and between two presses of the button. */
export const AUTOMATIC_SYNC_INTERVAL_MS = 60 * 60 * 1000;
export const MANUAL_SYNC_INTERVAL_MS = 60 * 1000;
/** A payout can change status for a while after it is created, so the recent ones are listed again. */
const relistMs = 45 * day;
const historyYears = 2;
/** Payouts whose lines are read in one run, and for how long; the rest follow on the next. */
const linesPerRun = 60;
const lineReadingBudgetMs = 40_000;

export type SquarePayoutSyncResult =
  | { status: "NOT_CONFIGURED" | "TOO_SOON" }
  | { status: "SUCCEEDED"; payouts: number; pending: number }
  | { status: "FAILED"; message: string };

async function claim(environment: string, now: Date, minimumGapMs: number) {
  const prisma = getPrisma();
  await prisma.squarePayoutSync.createMany({ data: [{ environment }], skipDuplicates: true });
  const claimed = await prisma.squarePayoutSync.updateMany({
    where: {
      environment,
      OR: [
        { lastAttemptAt: null },
        { lastAttemptAt: { lte: new Date(now.getTime() - minimumGapMs) } },
      ],
    },
    data: { lastAttemptAt: now },
  });
  return claimed.count === 1;
}

/** One-year windows from the start to now, so no single request asks for more than Square's default span. */
function windows(start: Date, now: Date) {
  const list: Array<{ beginTime: string; endTime: string }> = [];
  for (let from = start.getTime(); from < now.getTime(); from += 365 * day) {
    list.push({ beginTime: new Date(from).toISOString(), endTime: new Date(Math.min(from + 365 * day, now.getTime())).toISOString() });
  }
  return list;
}

function failureMessage(error: unknown) {
  if (error instanceof SquareAdapterError && error.code === "SQUARE_REQUEST_REJECTED") {
    if (error.providerCode === "FORBIDDEN" || error.providerCode === "INSUFFICIENT_SCOPES") {
      return "Square refused the request. Ask the system administrator to give the Square access token permission to read payouts (PAYOUTS_READ).";
    }
    if (error.providerCode === "UNAUTHORIZED" || error.providerCode?.startsWith("ACCESS_TOKEN")) {
      return "Square refused the request. Ask the system administrator to check the Square access token.";
    }
  }
  return "Square could not be read. It will be tried again.";
}

async function storeLines(
  configuration: SquareRuntimeConfiguration,
  payout: { id: string; providerPayoutId: string; providerVersion: number },
  fetcher: Fetcher | undefined,
) {
  const prisma = getPrisma();
  const lines = await listSquarePayoutLines(configuration, payout.providerPayoutId, fetcher);
  await prisma.$transaction([
    prisma.squarePayoutEntry.deleteMany({ where: { payoutId: payout.id } }),
    prisma.squarePayoutEntry.createMany({
      // Two reads can overlap during a long first run.
      skipDuplicates: true,
      data: lines.map((line) => ({
        payoutId: payout.id,
        providerEntryId: line.id,
        type: line.type,
        grossCents: line.grossCents,
        feeCents: line.feeCents,
        netCents: line.netCents,
        providerPaymentId: line.paymentId,
        providerRefundId: line.refundId,
      })),
    }),
    prisma.squarePayout.update({ where: { id: payout.id }, data: { entriesVersion: payout.providerVersion } }),
  ]);
}

export async function syncSquarePayouts(
  options: { manual?: boolean; now?: Date; configuration?: SquareRuntimeConfiguration; fetcher?: Fetcher } = {},
): Promise<SquarePayoutSyncResult> {
  const configuration = options.configuration ?? getSquareConfiguration();
  if (!configuration.paymentConfigured) return { status: "NOT_CONFIGURED" };
  const prisma = getPrisma();
  const environment = configuration.environment;
  const now = options.now ?? new Date();
  const state = await prisma.squarePayoutSync.findUnique({ where: { environment } });
  // A backlog is worked off sooner, but a read that failed waits the full hour.
  const gap = options.manual || (state && state.pendingPayouts > 0 && !state.lastError) ? MANUAL_SYNC_INTERVAL_MS : AUTOMATIC_SYNC_INTERVAL_MS;
  if (!(await claim(environment, now, gap))) return { status: "TOO_SOON" };

  try {
    const newest = state?.lastSucceededAt
      ? await prisma.squarePayout.findFirst({ where: { environment, locationId: configuration.locationId }, orderBy: { providerCreatedAt: "desc" }, select: { providerCreatedAt: true } })
      : null;
    const start = newest ? new Date(newest.providerCreatedAt.getTime() - relistMs) : new Date(now.getTime() - historyYears * 365 * day);
    const headers: SquarePayoutHeader[] = [];
    for (const window of windows(start, now)) headers.push(...await listSquarePayouts(configuration, window, options.fetcher));
    for (const payout of headers) {
      const values = {
        locationId: payout.locationId,
        status: payout.status,
        arrivalDate: payout.arrivalDate,
        amountCents: payout.amountCents,
        providerCreatedAt: new Date(payout.createdAt),
        providerVersion: payout.version,
      };
      await prisma.squarePayout.upsert({
        where: { environment_providerPayoutId: { environment, providerPayoutId: payout.id } },
        create: { environment, providerPayoutId: payout.id, ...values },
        update: values,
      });
    }

    const stored = await prisma.squarePayout.findMany({
      where: { environment, locationId: configuration.locationId },
      orderBy: { providerCreatedAt: "desc" },
      select: { id: true, providerPayoutId: true, providerVersion: true, entriesVersion: true },
    });
    const stale = stored.filter((payout) => payout.entriesVersion !== payout.providerVersion);
    let read = 0;
    let firstError: unknown = null;
    const startedAt = Date.now();
    // One unreadable payout must not hold back the ones after it.
    for (const payout of stale.slice(0, linesPerRun)) {
      if (Date.now() - startedAt > lineReadingBudgetMs) break;
      try {
        await storeLines(configuration, payout, options.fetcher);
        read += 1;
      } catch (error) {
        firstError ??= error;
        // Square being slow or busy would fail the rest too.
        if (error instanceof SquareAdapterError && error.retryable) break;
      }
    }
    const pending = stale.length - read;
    if (firstError) {
      logError("Reading lines of a Square payout failed", firstError);
      const message = failureMessage(firstError);
      // The list itself was read, so only the lines are marked as behind.
      await prisma.squarePayoutSync.update({ where: { environment }, data: { lastSucceededAt: now, lastError: message, pendingPayouts: pending } });
      return { status: "FAILED", message };
    }
    await prisma.squarePayoutSync.update({ where: { environment }, data: { lastSucceededAt: now, lastError: null, pendingPayouts: pending } });
    return { status: "SUCCEEDED", payouts: headers.length, pending };
  } catch (error) {
    logError("Reading Square payouts failed", error);
    const message = failureMessage(error);
    await prisma.squarePayoutSync.update({ where: { environment }, data: { lastError: message } });
    return { status: "FAILED", message };
  }
}

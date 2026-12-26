/**
 * Waits out a short database pause (the host's backup stops the database for a few seconds) instead of showing an
 * error page. Only single reads outside a transaction are repeated: reading twice changes nothing, while a write whose
 * connection dropped may already have been saved, so writes, transactions and raw queries always fail at once.
 */

const readOperations = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
]);

/** Prisma: cannot reach the server, the server timed out, or the server closed the connection. */
const connectionCodes = new Set(["P1001", "P1002", "P1017"]);

/** What a stopping or starting PostgreSQL says when Prisma gives the failure no code. */
const connectionMessage =
  /terminating connection due to administrator command|the database system is (starting up|shutting down|not yet accepting connections)|Server has closed the connection|Can't reach database server/i;

/**
 * Pauses between attempts, about twenty seconds in all. The wait is this long because after the database restarts,
 * Prisma keeps handing out its old, dead connections until they for up to about fifteen seconds.
 */
const delaysMs = [250, 500, 1000, ...Array<number>(9).fill(2000)];
/** No new attempt starts after this long, however slowly the attempts themselves fail. */
const budgetMs = 20_000;
/** After a full wait ran out for any other reason than an old connection, the database is down, not paused: fail at once for this long. */
const giveUpMs = 30_000;

/** Whether only an old connection to a running server was closed, which clears by itself. */
function isClosedConnection(error: unknown): boolean {
  const { code, errorCode, message } = error as Error & { code?: unknown; errorCode?: unknown };
  return code === "P1017" || errorCode === "P1017" || /terminating connection|Server has closed the connection/i.test(message);
}

export function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, errorCode } = error as Error & { code?: unknown; errorCode?: unknown };
  if (typeof code === "string" && connectionCodes.has(code)) return true;
  if (typeof errorCode === "string" && connectionCodes.has(errorCode)) return true;
  return connectionMessage.test(error.message);
}

export type ReadRetryOptions = {
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  onRecovered?: (attempts: number, waitedMs: number) => void;
};

export function createReadRetry(options: ReadRetryOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  let gaveUpUntil = 0;

  return async function retryRead<T>(operation: string, inTransaction: boolean, run: () => Promise<T>): Promise<T> {
    if (inTransaction || !readOperations.has(operation)) return run();
    const startedAt = now();
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = await run();
        gaveUpUntil = 0;
        if (attempt > 0) options.onRecovered?.(attempt, now() - startedAt);
        return result;
      } catch (error) {
        if (!isConnectionError(error) || now() < gaveUpUntil) throw error;
        const delay = delaysMs[attempt];
        if (delay === undefined || now() - startedAt + delay > budgetMs) {
          if (!isClosedConnection(error)) gaveUpUntil = now() + giveUpMs;
          throw error;
        }
        await sleep(delay);
      }
    }
  };
}

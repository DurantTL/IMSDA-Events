import { spawnSync } from "node:child_process";

/** Runs one coordinator save on a one-connection pool and returns how long it took. A wait for a second connection fails it. */
export function saveOnOneConnection(input: { tool: "scoring" | "baptism"; accountId: string; eventId: string; rowId: string }): number {
  const url = `${process.env.DATABASE_URL}${process.env.DATABASE_URL?.includes("?") ? "&" : "?"}connection_limit=1&pool_timeout=3`;
  const child = spawnSync("npx", ["tsx", "--require", "./scripts/support/allow-server-only.cjs", "scripts/support/coordinator-tool-pool-child.ts"], {
    env: { ...process.env, DATABASE_URL: url, CT_TOOL: input.tool, CT_ACCOUNT_ID: input.accountId, CT_EVENT_ID: input.eventId, CT_ROW_ID: input.rowId },
    encoding: "utf8",
    timeout: 60_000,
  });
  if (child.status !== 0) throw new Error(`FAILED: the one-connection save finished (status ${child.status}): ${child.stderr}`);
  return (JSON.parse(child.stdout.trim().split("\n").at(-1) ?? "{}") as { ms: number }).ms;
}

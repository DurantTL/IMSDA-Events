import { describe, expect, it, vi } from "vitest";
import { createReadRetry, isConnectionError } from "@/lib/database-retry";

const connectionError = () => Object.assign(new Error("Can't reach database server at `db:5432`"), { code: "P1001" });

/** A retry with a clock that only moves when it sleeps, so no test waits. */
function harness() {
  let time = 0;
  const sleeps: number[] = [];
  const onRecovered = vi.fn();
  const retry = createReadRetry({
    now: () => time,
    sleep: async (milliseconds) => { sleeps.push(milliseconds); time += milliseconds; },
    onRecovered,
  });
  return { retry, sleeps, onRecovered, advance: (milliseconds: number) => { time += milliseconds; } };
}

describe("waiting out a short database pause", () => {
  it("recognises a lost or refused connection and nothing else", () => {
    expect(isConnectionError(connectionError())).toBe(true);
    expect(isConnectionError(Object.assign(new Error("closed"), { code: "P1017" }))).toBe(true);
    expect(isConnectionError(Object.assign(new Error("start"), { errorCode: "P1001" }))).toBe(true);
    expect(isConnectionError(new Error("FATAL: terminating connection due to administrator command"))).toBe(true);
    expect(isConnectionError(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }))).toBe(false);
    expect(isConnectionError("P1001")).toBe(false);
  });

  it("repeats a read until the database answers", async () => {
    const { retry, sleeps, onRecovered } = harness();
    const run = vi.fn().mockRejectedValueOnce(connectionError()).mockRejectedValueOnce(connectionError()).mockResolvedValue("rows");
    await expect(retry("findMany", false, run)).resolves.toBe("rows");
    expect(run).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([250, 500]);
    expect(onRecovered).toHaveBeenCalledWith(2, 750);
  });

  it.each(["create", "createMany", "createManyAndReturn", "update", "updateMany", "upsert", "delete", "deleteMany"])(
    "never repeats %s, which may already have been saved",
    async (operation) => {
      const { retry } = harness();
      const run = vi.fn().mockRejectedValue(connectionError());
      await expect(retry(operation, false, run)).rejects.toThrow("Can't reach");
      expect(run).toHaveBeenCalledTimes(1);
    },
  );

  it("never repeats a query inside a transaction", async () => {
    const { retry } = harness();
    const run = vi.fn().mockRejectedValue(connectionError());
    await expect(retry("findFirst", true, run)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("passes any other failure straight through", async () => {
    const { retry, sleeps } = harness();
    const run = vi.fn().mockRejectedValue(new Error("bad query"));
    await expect(retry("findMany", false, run)).rejects.toThrow("bad query");
    expect(sleeps).toEqual([]);
  });

  it("gives up after about twenty seconds, then fails at once until the database has had time to return", async () => {
    const { retry, sleeps, advance } = harness();
    const down = vi.fn().mockRejectedValue(connectionError());
    await expect(retry("count", false, down)).rejects.toThrow();
    expect(sleeps.reduce((total, milliseconds) => total + milliseconds, 0)).toBe(19_750);

    down.mockClear();
    await expect(retry("count", false, down)).rejects.toThrow();
    expect(down).toHaveBeenCalledTimes(1);

    advance(30_000);
    down.mockClear();
    await expect(retry("count", false, down)).rejects.toThrow();
    expect(down.mock.calls.length).toBeGreaterThan(1);
  });

  it("keeps trying for the next read when old connections, not the server, were the problem", async () => {
    const { retry } = harness();
    const closed = vi.fn().mockRejectedValue(Object.assign(new Error("Server has closed the connection."), { code: "P1017" }));
    await expect(retry("count", false, closed)).rejects.toThrow();
    closed.mockClear();
    await expect(retry("count", false, closed)).rejects.toThrow();
    expect(closed.mock.calls.length).toBeGreaterThan(1);
  });

  it("starts no new attempt after the time budget when each failure is itself slow", async () => {
    const { retry, advance } = harness();
    const slow = vi.fn(async () => { advance(5_000); throw connectionError(); });
    await expect(retry("findUnique", false, slow)).rejects.toThrow();
    expect(slow).toHaveBeenCalledTimes(4);
  });
});

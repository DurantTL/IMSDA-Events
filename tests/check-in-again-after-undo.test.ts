import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOfflineCheckInQueue } from "@/components/use-offline-check-in-queue";
import { offlineCheckInStorageKey } from "@/modules/checkin/domain";

/** The desk's saved check-ins through the real hook, rendered once without a DOM. Synthetic data only. */

type QueueApi = ReturnType<typeof useOfflineCheckInQueue>;
const eventId = "event_synthetic_1";
let store: Map<string, string>;
let bodies: Array<{ idempotencyKey: string; savedAgoMs?: number }>;
let answers: Array<Response | Error>;

const stored = () => JSON.parse(store.get(offlineCheckInStorageKey(eventId)) ?? "[]") as Array<{ state: string; lastErrorCode: string }>;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const undone = () => reply(409, { error: "CHECK_IN_UNDONE_SINCE", message: "Not checked in." });
const accepted = () => reply(200, { checkedIn: true, disposition: "CREATED", checkIn: { checkedInAt: "2026-06-02T14:00:00.000Z" } });

function renderQueue(): QueueApi {
  let captured: QueueApi | null = null;
  function Harness() {
    captured = useOfflineCheckInQueue({ eventId, onConfirmed: () => {} });
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  return captured!;
}

beforeEach(() => {
  store = new Map();
  bodies = [];
  answers = [];
  let uuid = 0;
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  } });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const answer = answers.shift()!;
    if (answer instanceof Error) throw answer;
    return answer;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("a saved check-in refused because the arrival was undone since", () => {
  it("sends no age on the first tap, an age on retry, and a new check-in when staff check in again", async () => {
    const queue = renderQueue();
    answers = [new Error("offline"), undone(), undone(), accepted()];

    await queue.requestCheckIn("att-1");
    expect(bodies[0]).not.toHaveProperty("savedAgoMs");

    await queue.retryAll();
    expect(bodies[1]).toMatchObject({ idempotencyKey: bodies[0]!.idempotencyKey });
    expect(bodies[1]!.savedAgoMs).toBeGreaterThanOrEqual(0);
    expect(stored()).toMatchObject([{ state: "CONFLICT", lastErrorCode: "CHECK_IN_UNDONE_SINCE" }]);

    // Retry all keeps sending the saved one.
    await queue.retryAll();
    expect(bodies[2]).toMatchObject({ idempotencyKey: bodies[0]!.idempotencyKey });
    expect(bodies[2]).toHaveProperty("savedAgoMs");

    await expect(queue.requestCheckIn("att-1")).resolves.toMatchObject({ status: "CONFIRMED" });
    expect(bodies[3]!.idempotencyKey).not.toBe(bodies[0]!.idempotencyKey);
    expect(bodies[3]).not.toHaveProperty("savedAgoMs");
    expect(stored()).toEqual([]);
  });
});

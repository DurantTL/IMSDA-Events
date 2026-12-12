import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Check-in writes (#2047, slice 2) against an in-memory stand-in for the tables: a double tap counts once, undo clears the
 * pairing, two alternates racing for one seat cannot both win, the reset needs its word, and no audit entry carries a name.
 * Synthetic data only.
 */
type Row = Record<string, unknown> & { id: string };
const store = vi.hoisted(() => ({
  delegates: [] as Array<Record<string, unknown> & { id: string }>,
  settings: null as null | Record<string, unknown>,
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma-errors", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/prisma-errors")>()), pauseBeforeRetry: async () => undefined }));
vi.mock("@/lib/prisma", async () => {
  const { Prisma } = await import("@prisma/client");
  const uniqueViolation = () => new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, expected]) => {
      if (key === "OR") return (expected as Array<Record<string, unknown>>).some((branch) => matches(row, branch));
      if (expected !== null && typeof expected === "object" && "not" in (expected as object)) return (row[key] ?? null) !== (expected as { not: unknown }).not;
      return (row[key] ?? null) === expected;
    });
  const violatesUnique = (row: Row, data: Record<string, unknown>) => {
    const next = { ...row, ...data };
    return store.delegates.some((other) =>
      other.id !== row.id
      && ((next.clickerNumber != null && other.eventId === next.eventId && other.clickerNumber === next.clickerNumber)
        || (next.standsInForId != null && other.standsInForId === next.standsInForId)));
  };
  const tx = {
    event: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === "event-1" ? { id: "event-1" } : null) },
    constituencyDelegate: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => store.delegates.filter((row) => matches(row, where)).map((row) => ({ ...row })),
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const row = store.delegates.find((candidate) => matches(candidate, where));
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const rows = store.delegates.filter((row) => matches(row, where));
        for (const row of rows) {
          if (violatesUnique(row, data)) throw uniqueViolation();
          Object.assign(row, data);
        }
        return { count: rows.length };
      },
    },
    constituencySessionSettings: {
      findUnique: async () => (store.settings ? { ...store.settings } : null),
      upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        store.settings = store.settings ? Object.assign(store.settings, update) : { quorumPercent: 51, virtualAllowed: false, majorFractionFrom: null, meetingOpenedAt: null, meetingOpenedByUserId: null, ...create };
        return store.settings;
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (!store.settings || !matches(store.settings, where)) return { count: 0 };
        Object.assign(store.settings, data);
        return { count: 1 };
      },
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => { store.audits.push(data); return data; } },
  };
  return { getPrisma: () => ({ ...tx, $transaction: async (work: (client: typeof tx) => unknown) => work(tx) }) };
});

import { ConstituencyError } from "@/modules/constituency-session/access";
import { computeQuorum } from "@/modules/constituency-session/checkin-domain";
import {
  auditCheckedInExport,
  checkInDelegate,
  declareMeetingOpen,
  getSessionSettings,
  listSeats,
  resetCheckIns,
  saveSessionSettings,
  undoCheckIn,
} from "@/modules/constituency-session/checkin-repository";

const delegate = (id: string, overrides: Record<string, unknown> = {}): Row => ({
  id,
  eventId: "event-1",
  firstName: `First${id}`,
  lastName: `Last${id}`,
  churchName: "Maple Grove",
  area: "North",
  delegateType: "REGULAR",
  checkedInAt: null,
  checkedInByUserId: null,
  attendanceMode: null,
  clickerNumber: null,
  standsInForId: null,
  ...overrides,
});
const row = (id: string) => store.delegates.find((candidate) => candidate.id === id)!;
const auditText = () => JSON.stringify(store.audits);
const refusal = async (run: Promise<unknown>) => {
  try { await run; } catch (error) { if (error instanceof ConstituencyError) return error; throw error; }
  throw new Error("expected a refusal");
};

beforeEach(() => {
  store.delegates = [delegate("r1"), delegate("r2"), delegate("a1", { delegateType: "ALTERNATE" }), delegate("a2", { delegateType: "ALTERNATE" }), delegate("g1", { delegateType: "AT_LARGE", churchName: "Elm Street" })];
  store.settings = null;
  store.audits = [];
});

describe("checking in", () => {
  it("records time, who, mode and clicker, and audits ids only", async () => {
    expect(await checkInDelegate("event-1", "admin-1", "r1", { mode: "IN_PERSON", clickerNumber: "42" })).toEqual({ checkedIn: true, alreadyCheckedIn: false });
    expect(row("r1")).toMatchObject({ checkedInByUserId: "admin-1", attendanceMode: "IN_PERSON", clickerNumber: 42 });
    expect(row("r1").checkedInAt).toBeInstanceOf(Date);
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0]).toMatchObject({ action: "CONSTITUENCY_DELEGATE_CHECKED_IN", entityId: "r1", metadata: { delegateId: "r1", mode: "IN_PERSON", clickerAssigned: true } });
    expect(auditText()).not.toMatch(/First|Last|Maple|clickerNumber/);
  });

  it("counts a double tap once: the second changes nothing and writes no second audit entry", async () => {
    await checkInDelegate("event-1", "admin-1", "r1", { mode: "IN_PERSON" });
    const first = (row("r1").checkedInAt as Date).getTime();
    expect(await checkInDelegate("event-1", "admin-2", "r1", { mode: "IN_PERSON", clickerNumber: "9" })).toEqual({ checkedIn: true, alreadyCheckedIn: true, clickerIgnored: true });
    expect(await checkInDelegate("event-1", "admin-2", "r1", { mode: "IN_PERSON" })).toEqual({ checkedIn: true, alreadyCheckedIn: true });
    expect(row("r1")).toMatchObject({ checkedInByUserId: "admin-1", clickerNumber: null });
    expect((row("r1").checkedInAt as Date).getTime()).toBe(first);
    expect(store.audits).toHaveLength(1);
    const two = await Promise.all([checkInDelegate("event-1", "admin-1", "r2", { mode: "IN_PERSON" }), checkInDelegate("event-1", "admin-1", "r2", { mode: "IN_PERSON" })]);
    expect(two.filter((result) => !result.alreadyCheckedIn)).toHaveLength(1);
    expect(store.audits.filter((entry) => entry.entityId === "r2")).toHaveLength(1);
  });

  it("refuses virtual attendance until the event allows it", async () => {
    expect((await refusal(checkInDelegate("event-1", "admin-1", "r1", { mode: "VIRTUAL" }))).code).toBe("CHECK_IN_REFUSED");
    expect(row("r1").checkedInAt).toBeNull();
    await saveSessionSettings("event-1", "admin-1", { quorumPercent: 51, virtualAllowed: true });
    await checkInDelegate("event-1", "admin-1", "r1", { mode: "VIRTUAL" });
    expect(row("r1").attendanceMode).toBe("VIRTUAL");
  });

  it("refuses to turn virtual attendance off while a delegate is checked in virtually", async () => {
    await saveSessionSettings("event-1", "admin-1", { quorumPercent: 51, virtualAllowed: true });
    await checkInDelegate("event-1", "admin-1", "r1", { mode: "VIRTUAL" });
    const refused = await refusal(saveSessionSettings("event-1", "admin-1", { quorumPercent: 51, virtualAllowed: false }));
    expect(refused).toMatchObject({ code: "CHECK_IN_REFUSED", status: 409, message: "1 delegate is checked in virtually; undo that check-in first." });
    expect(store.settings).toMatchObject({ virtualAllowed: true });
    await checkInDelegate("event-1", "admin-1", "r2", { mode: "VIRTUAL" });
    expect((await refusal(saveSessionSettings("event-1", "admin-1", { quorumPercent: 51, virtualAllowed: false }))).message).toBe("2 delegates are checked in virtually; undo those check-ins first.");
    await undoCheckIn("event-1", "admin-1", "r1");
    await undoCheckIn("event-1", "admin-1", "r2");
    await saveSessionSettings("event-1", "admin-1", { quorumPercent: 51, virtualAllowed: false });
    expect(store.settings).toMatchObject({ virtualAllowed: false });
  });

  it("answers 400 for a bad seat on a real delegate and 404 for a missing delegate", async () => {
    expect(await refusal(checkInDelegate("event-1", "admin-1", "a1", { mode: "IN_PERSON", standsInForId: "nope" }))).toMatchObject({ status: 400, code: "CHECK_IN_REFUSED" });
    expect(await refusal(checkInDelegate("event-1", "admin-1", "nobody", { mode: "IN_PERSON" }))).toMatchObject({ status: 404 });
  });

  it("refuses a clicker number someone has, and a bad one, naming them in plain words", async () => {
    await checkInDelegate("event-1", "admin-1", "r1", { mode: "IN_PERSON", clickerNumber: "5" });
    const taken = await refusal(checkInDelegate("event-1", "admin-1", "r2", { mode: "IN_PERSON", clickerNumber: "5" }));
    expect(taken).toMatchObject({ code: "CLICKER_IN_USE", status: 409 });
    expect((await refusal(checkInDelegate("event-1", "admin-1", "r2", { mode: "IN_PERSON", clickerNumber: "0" }))).status).toBe(400);
    expect(row("r2").checkedInAt).toBeNull();
  });

  it("answers 404 for a delegate who is not on this event's list", async () => {
    expect((await refusal(checkInDelegate("event-1", "admin-1", "nobody", { mode: "IN_PERSON" }))).status).toBe(404);
  });
});

describe("an alternate taking a seat", () => {
  it("counts the seat once and shows the regular delegate as represented", async () => {
    await checkInDelegate("event-1", "admin-1", "a1", { mode: "IN_PERSON", standsInForId: "r1" });
    const quorum = computeQuorum(await listSeats("event-1"), await getSessionSettings("event-1"));
    expect(quorum).toMatchObject({ regularTotal: 2, regularPresent: 1, regularRepresented: 1, regularCheckedIn: 0 });
    expect((await refusal(checkInDelegate("event-1", "admin-1", "r1", { mode: "IN_PERSON" }))).code).toBe("CHECK_IN_REFUSED");
  });

  it("refuses a regular delegate who is already checked in", async () => {
    await checkInDelegate("event-1", "admin-1", "r1", { mode: "IN_PERSON" });
    await refusal(checkInDelegate("event-1", "admin-1", "a1", { mode: "IN_PERSON", standsInForId: "r1" }));
    expect(row("a1").checkedInAt).toBeNull();
  });

  it("lets only one of two alternates racing for one seat win", async () => {
    const results = await Promise.allSettled([
      checkInDelegate("event-1", "admin-1", "a1", { mode: "IN_PERSON", standsInForId: "r1" }),
      checkInDelegate("event-1", "admin-2", "a2", { mode: "IN_PERSON", standsInForId: "r1" }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConstituencyError);
    expect(store.delegates.filter((candidate) => candidate.standsInForId === "r1")).toHaveLength(1);
    expect(computeQuorum(await listSeats("event-1"), await getSessionSettings("event-1")).regularPresent).toBe(1);
  });

  it("refuses an at-large delegate standing in for anyone", async () => {
    store.delegates.push(delegate("g2", { delegateType: "AT_LARGE" }));
    await refusal(checkInDelegate("event-1", "admin-1", "g2", { mode: "IN_PERSON", standsInForId: "r1" }));
    expect(row("g2").checkedInAt).toBeNull();
  });
});

describe("undo", () => {
  it("clears time, mode, clicker and the seat, so the regular delegate is pending again", async () => {
    await checkInDelegate("event-1", "admin-1", "a1", { mode: "IN_PERSON", clickerNumber: "7", standsInForId: "r1" });
    expect(await undoCheckIn("event-1", "admin-1", "a1")).toEqual({ undone: true, clearedSeat: true });
    expect(row("a1")).toMatchObject({ checkedInAt: null, attendanceMode: null, clickerNumber: null, standsInForId: null });
    expect(computeQuorum(await listSeats("event-1"), await getSessionSettings("event-1")).regularPresent).toBe(0);
    expect(store.audits.at(-1)).toMatchObject({ action: "CONSTITUENCY_DELEGATE_CHECK_IN_UNDONE", metadata: { delegateId: "a1", clearedSeat: true, hadClicker: true } });
    // The clicker number is free again, and the regular delegate can check in.
    await checkInDelegate("event-1", "admin-1", "r2", { mode: "IN_PERSON", clickerNumber: "7" });
    await checkInDelegate("event-1", "admin-1", "r1", { mode: "IN_PERSON" });
  });

  it("is a no-op for someone not checked in, and 404 for someone not on the list", async () => {
    expect(await undoCheckIn("event-1", "admin-1", "r1")).toEqual({ undone: false, clearedSeat: false });
    expect(store.audits).toHaveLength(0);
    expect((await refusal(undoCheckIn("event-1", "admin-1", "nobody"))).status).toBe(404);
  });
});

describe("the meeting declared open", () => {
  it("is recorded once, with who and when, and a second call leaves the first alone", async () => {
    await checkInDelegate("event-1", "admin-1", "r1", { mode: "IN_PERSON" });
    const first = await declareMeetingOpen("event-1", "admin-1");
    expect(first.declared).toBe(true);
    const again = await declareMeetingOpen("event-1", "admin-2");
    expect(again).toMatchObject({ declared: false, openedAt: first.openedAt });
    expect(store.settings).toMatchObject({ meetingOpenedByUserId: "admin-1" });
    const entries = store.audits.filter((entry) => entry.action === "CONSTITUENCY_MEETING_DECLARED_OPEN");
    expect(entries).toHaveLength(1);
    expect(entries[0].metadata).toEqual({ regularTotal: 2, regularPresent: 1, quorumPercent: 51, quorumMet: false });
  });
});

describe("settings", () => {
  it("defaults to 51 percent and in person only, and saves with an audit of the values", async () => {
    expect(await getSessionSettings("event-1")).toMatchObject({ quorumPercent: 51, virtualAllowed: false, meetingOpenedAt: null });
    await saveSessionSettings("event-1", "admin-1", { quorumPercent: 60, virtualAllowed: true });
    expect(await getSessionSettings("event-1")).toMatchObject({ quorumPercent: 60, virtualAllowed: true });
    expect(store.audits.at(-1)).toMatchObject({ action: "CONSTITUENCY_SETTINGS_CHANGED", metadata: { quorumPercent: 60, virtualAllowed: true, previousQuorumPercent: 51, previousVirtualAllowed: false } });
  });
});

describe("the allotment's leftover-members rule", () => {
  it("is blank by default, saved and audited with ids and values only, blanked again, and left alone when absent", async () => {
    expect((await getSessionSettings("event-1")).majorFractionFrom).toBeNull();
    expect(await saveSessionSettings("event-1", "admin-1", { quorumPercent: 51, virtualAllowed: false, majorFractionFrom: 13 })).toMatchObject({ majorFractionFrom: 13 });
    expect((await getSessionSettings("event-1")).majorFractionFrom).toBe(13);
    expect(store.audits.at(-1)).toMatchObject({ action: "CONSTITUENCY_SETTINGS_CHANGED", actorUserId: "admin-1", metadata: { majorFractionFrom: 13, previousMajorFractionFrom: null } });
    await saveSessionSettings("event-1", "admin-1", { quorumPercent: 55, virtualAllowed: false });
    expect((await getSessionSettings("event-1")).majorFractionFrom).toBe(13);
    await saveSessionSettings("event-1", "admin-1", { quorumPercent: 55, virtualAllowed: false, majorFractionFrom: null });
    expect((await getSessionSettings("event-1")).majorFractionFrom).toBeNull();
    expect(store.audits.at(-1)).toMatchObject({ metadata: { majorFractionFrom: null, previousMajorFractionFrom: 13 } });
  });
});

describe("the dry-run reset", () => {
  it("clears nothing without the typed word", async () => {
    await checkInDelegate("event-1", "admin-1", "r1", { mode: "IN_PERSON" });
    for (const wrong of ["", "yes", "reset all"]) {
      expect(await refusal(resetCheckIns("event-1", "admin-1", wrong))).toMatchObject({ code: "RESET_NOT_CONFIRMED", status: 400 });
    }
    expect(row("r1").checkedInAt).toBeInstanceOf(Date);
  });

  it("clears every check-in, pairing, clicker and the declared-open moment, and audits counts only", async () => {
    await checkInDelegate("event-1", "admin-1", "r2", { mode: "IN_PERSON", clickerNumber: "3" });
    await checkInDelegate("event-1", "admin-1", "a1", { mode: "IN_PERSON", standsInForId: "r1" });
    await declareMeetingOpen("event-1", "admin-1");
    store.audits = [];
    expect(await resetCheckIns("event-1", "admin-1", " reset ")).toEqual({ clearedCheckIns: 2, clearedMeetingOpen: true });
    for (const candidate of store.delegates) expect(candidate).toMatchObject({ checkedInAt: null, clickerNumber: null, standsInForId: null, attendanceMode: null });
    expect(store.settings).toMatchObject({ meetingOpenedAt: null, meetingOpenedByUserId: null });
    expect(store.delegates).toHaveLength(5);
    expect(store.audits).toHaveLength(1);
    expect(store.audits[0]).toMatchObject({ action: "CONSTITUENCY_CHECK_INS_RESET", metadata: { clearedCheckIns: 2, clearedMeetingOpen: true } });
    expect(auditText()).not.toMatch(/First|Last|Maple/);
  });
});

describe("audit entries carry no names", () => {
  it("holds ids, counts and settings only across every action", async () => {
    await checkInDelegate("event-1", "admin-1", "a1", { mode: "IN_PERSON", clickerNumber: "8", standsInForId: "r1" });
    await undoCheckIn("event-1", "admin-1", "a1");
    await saveSessionSettings("event-1", "admin-1", { quorumPercent: 51, virtualAllowed: false });
    await declareMeetingOpen("event-1", "admin-1");
    await auditCheckedInExport("event-1", "admin-1", 3);
    await resetCheckIns("event-1", "admin-1", "RESET");
    expect(store.audits.length).toBeGreaterThanOrEqual(6);
    expect(auditText()).not.toMatch(/First|Last|Maple|Elm|@/);
  });
});

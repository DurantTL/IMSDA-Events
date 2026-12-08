import { describe, expect, it } from "vitest";
import {
  CheckInRuleError,
  DEFAULT_SESSION_SETTINGS,
  checkInBuckets,
  checkInSchema,
  checkedInCsvRows,
  churchProgress,
  computeQuorum,
  filterSeats,
  freeSeatsFor,
  isResetConfirmed,
  parseClickerNumber,
  parseSeatFilters,
  planCheckIn,
  resetSchema,
  seatStatus,
  seatsNeeded,
  settingsSchema,
  validSeatPairs,
  type SeatRow,
} from "@/modules/constituency-session/checkin-domain";
import { toCsv } from "@/modules/reporting/csv";
import { delegateTypeLabels, type DelegateType } from "@/modules/constituency-session/shared";

/** Check-in and quorum rules (#2047, slice 2). Synthetic names only. */

let nextId = 1;
const seat = (overrides: Partial<SeatRow> = {}): SeatRow => ({
  id: `s-${nextId++}`,
  firstName: "Avery",
  lastName: "Sample",
  churchName: "Maple Grove",
  area: "North",
  delegateType: "REGULAR",
  checkedInAt: null,
  attendanceMode: null,
  clickerNumber: null,
  standsInForId: null,
  ...overrides,
});
const at = (minute: number) => new Date(Date.UTC(2027, 8, 29, 14, minute, 0));
const checkedIn = (overrides: Partial<SeatRow> = {}) => seat({ checkedInAt: at(0), attendanceMode: "IN_PERSON", ...overrides });
const settings = { ...DEFAULT_SESSION_SETTINGS };
const roster = (count: number, type: DelegateType = "REGULAR") => Array.from({ length: count }, () => seat({ delegateType: type }));

function refusedWith(run: () => unknown): CheckInRuleError {
  try {
    run();
  } catch (error) {
    if (error instanceof CheckInRuleError) return error;
    throw error;
  }
  throw new Error("expected the rule to refuse");
}

describe("the quorum figures", () => {
  it("rounds the seats needed up: 51 percent of 100 is 51, of 10 is 6, of 3 is 2", () => {
    expect(seatsNeeded(100, 51)).toBe(51);
    expect(seatsNeeded(10, 51)).toBe(6);
    expect(seatsNeeded(3, 51)).toBe(2);
    expect(seatsNeeded(0, 51)).toBe(0);
    expect(seatsNeeded(7, 100)).toBe(7);
  });

  it("counts only regular delegates, and sets the quorum at the settable percent", () => {
    const regulars = roster(10).map((row, index) => (index < 5 ? { ...row, checkedInAt: at(0), attendanceMode: "IN_PERSON" as const } : row));
    const atLarge = roster(4, "AT_LARGE").map((row) => ({ ...row, checkedInAt: at(1), attendanceMode: "IN_PERSON" as const }));
    const observers = roster(2, "OBSERVER").map((row) => ({ ...row, checkedInAt: at(1), attendanceMode: "IN_PERSON" as const }));
    const summary = computeQuorum([...regulars, ...atLarge, ...observers], settings);
    expect(summary).toMatchObject({ regularTotal: 10, regularPresent: 5, regularPending: 5, percentPresent: 50, seatsNeeded: 6, seatsShort: 1, quorumMet: false });
    expect(summary.atLarge).toEqual({ total: 4, present: 4 });
    expect(summary.observers).toEqual({ total: 2, present: 2 });
    // At-large and observers never tip the quorum.
    expect(computeQuorum([...regulars, ...atLarge, ...observers], { ...settings, quorumPercent: 50 }).quorumMet).toBe(true);
  });

  it("meets the quorum at exactly the threshold and not one seat before", () => {
    const rows = (present: number) => roster(10).map((row, index) => (index < present ? { ...row, checkedInAt: at(0), attendanceMode: "IN_PERSON" as const } : row));
    expect(computeQuorum(rows(5), settings).quorumMet).toBe(false);
    expect(computeQuorum(rows(6), settings).quorumMet).toBe(true);
    expect(computeQuorum(rows(6), settings).seatsShort).toBe(0);
  });

  it("is not met, and not divided by zero, with no regular delegates", () => {
    expect(computeQuorum([], settings)).toMatchObject({ regularTotal: 0, percentPresent: 0, quorumMet: false });
  });

  it("counts a seat an alternate fills once, and shows the regular delegate as represented", () => {
    const absent = seat();
    const alternate = checkedIn({ delegateType: "ALTERNATE", standsInForId: absent.id });
    const present = checkedIn();
    const rows = [absent, alternate, present];
    const summary = computeQuorum(rows, settings);
    expect(summary).toMatchObject({ regularTotal: 2, regularPresent: 2, regularCheckedIn: 1, regularRepresented: 1, regularPending: 0 });
    expect(summary.alternates).toEqual({ total: 1, present: 1, standingIn: 1 });
    expect(seatStatus(absent, validSeatPairs(rows))).toBe("REPRESENTED");
    expect(seatStatus(alternate, validSeatPairs(rows))).toBe("CHECKED_IN");
  });

  it("does not count an alternate who is in nobody's seat", () => {
    const rows = [seat(), checkedIn({ delegateType: "ALTERNATE" })];
    expect(computeQuorum(rows, settings)).toMatchObject({ regularPresent: 0, regularPending: 1 });
  });

  it("does not double count when a pairing is no longer valid (the regular is present, or moved church)", () => {
    const regular = checkedIn();
    const alternate = checkedIn({ delegateType: "ALTERNATE", standsInForId: regular.id });
    expect(computeQuorum([regular, alternate], settings).regularPresent).toBe(1);
    const moved = seat({ churchName: "Elm Street" });
    const stale = checkedIn({ delegateType: "ALTERNATE", standsInForId: moved.id });
    expect(computeQuorum([moved, stale], settings)).toMatchObject({ regularPresent: 0, regularRepresented: 0 });
  });

  it("splits presence by in person and virtual, one per seat", () => {
    const rows = [checkedIn(), checkedIn({ attendanceMode: "VIRTUAL" }), checkedIn({ delegateType: "AT_LARGE", attendanceMode: "VIRTUAL" })];
    expect(computeQuorum(rows, settings)).toMatchObject({ inPersonPresent: 1, virtualPresent: 1 });
  });

  it("marks the meeting declared open without changing the counts", () => {
    const open = computeQuorum(roster(4), { ...settings, meetingOpenedAt: at(30), meetingOpenedByUserId: "u-1" });
    expect(open).toMatchObject({ meetingDeclaredOpen: true, quorumMet: false });
  });
});

describe("checking a delegate in", () => {
  it("checks in a regular delegate in person with no clicker", () => {
    const delegate = seat();
    expect(planCheckIn([delegate], delegate.id, { mode: "IN_PERSON" }, settings)).toEqual({ kind: "CHECK_IN", mode: "IN_PERSON", clickerNumber: null, standsInForId: null });
  });

  it("does nothing, and is not an error, for someone already checked in", () => {
    const delegate = checkedIn();
    expect(planCheckIn([delegate], delegate.id, { mode: "IN_PERSON", clickerNumber: "5" }, settings)).toEqual({ kind: "ALREADY_CHECKED_IN" });
  });

  it("offers virtual attendance only when the event allows it", () => {
    const delegate = seat();
    expect(refusedWith(() => planCheckIn([delegate], delegate.id, { mode: "VIRTUAL" }, settings)).code).toBe("VIRTUAL_NOT_ALLOWED");
    expect(planCheckIn([delegate], delegate.id, { mode: "VIRTUAL" }, { ...settings, virtualAllowed: true })).toMatchObject({ mode: "VIRTUAL" });
    expect(refusedWith(() => planCheckIn([delegate], delegate.id, { mode: "ELSEWHERE" }, settings)).code).toBe("INVALID_MODE");
  });

  it("keeps clicker numbers unique and in range, in plain words", () => {
    const holder = checkedIn({ clickerNumber: 12 });
    const delegate = seat();
    const taken = refusedWith(() => planCheckIn([holder, delegate], delegate.id, { mode: "IN_PERSON", clickerNumber: "12" }, settings));
    expect(taken.code).toBe("CLICKER_IN_USE");
    expect(taken.message).toBe("Clicker 12 is already given to another delegate. Pick a different number.");
    expect(planCheckIn([holder, delegate], delegate.id, { mode: "IN_PERSON", clickerNumber: " 13 " }, settings)).toMatchObject({ clickerNumber: 13 });
    for (const bad of ["0", "10000", "-3", "1.5", "abc", "12a"]) expect(refusedWith(() => parseClickerNumber(bad)).code).toBe("INVALID_CLICKER");
    expect(parseClickerNumber("")).toBeNull();
    expect(parseClickerNumber(null)).toBeNull();
    expect(parseClickerNumber(7)).toBe(7);
  });

  it("rounds the percent present down, so 26 of 51 never reads 51", () => {
    const rows = [...Array.from({ length: 26 }, () => checkedIn()), ...roster(25)];
    expect(computeQuorum(rows, settings)).toMatchObject({ regularTotal: 51, regularPresent: 26, percentPresent: 50.9, quorumMet: false });
    const hundred = [...Array.from({ length: 29 }, () => checkedIn()), ...roster(71)];
    expect(computeQuorum(hundred, settings).percentPresent).toBe(29);
  });

  it("counts every virtual check-in, of any type, apart from the seats", () => {
    const rows = [checkedIn({ attendanceMode: "VIRTUAL" }), checkedIn({ delegateType: "AT_LARGE", attendanceMode: "VIRTUAL" }), checkedIn(), seat()];
    expect(computeQuorum(rows, settings)).toMatchObject({ virtualCheckedIn: 2, virtualPresent: 1 });
  });

  it("ignores a stale pairing when listing free seats and refusing a taken one", () => {
    const absent = seat();
    const alternate = seat({ delegateType: "ALTERNATE" });
    const stale = checkedIn({ delegateType: "ALTERNATE", churchName: "Elm Street", standsInForId: absent.id });
    expect(freeSeatsFor([absent, stale, alternate], alternate).map((row) => row.id)).toEqual([absent.id]);
    expect(planCheckIn([absent, stale, alternate], alternate.id, { mode: "IN_PERSON", standsInForId: absent.id }, settings)).toMatchObject({ standsInForId: absent.id });
  });

  it("tells a missing delegate from a missing seat", () => {
    const alternate = seat({ delegateType: "ALTERNATE" });
    expect(refusedWith(() => planCheckIn([alternate], "nobody", { mode: "IN_PERSON" }, settings)).code).toBe("DELEGATE_NOT_FOUND");
  });

  it("lets an alternate take the free seat of an absent regular delegate of the same church", () => {
    const absent = seat();
    const alternate = seat({ delegateType: "ALTERNATE" });
    expect(planCheckIn([absent, alternate], alternate.id, { mode: "IN_PERSON", standsInForId: absent.id }, settings)).toMatchObject({ standsInForId: absent.id });
    expect(freeSeatsFor([absent, alternate], alternate).map((row) => row.id)).toEqual([absent.id]);
  });

  it("refuses a seat that is another church's, present, taken, or not a regular delegate's", () => {
    const alternate = seat({ delegateType: "ALTERNATE" });
    const input = (id: string) => ({ mode: "IN_PERSON", standsInForId: id });
    const elsewhere = seat({ churchName: "Elm Street" });
    expect(refusedWith(() => planCheckIn([elsewhere, alternate], alternate.id, input(elsewhere.id), settings)).code).toBe("SEAT_OTHER_CHURCH");
    const present = checkedIn();
    expect(refusedWith(() => planCheckIn([present, alternate], alternate.id, input(present.id), settings)).code).toBe("SEAT_ALREADY_PRESENT");
    const absent = seat();
    const first = checkedIn({ delegateType: "ALTERNATE", standsInForId: absent.id });
    expect(refusedWith(() => planCheckIn([absent, first, alternate], alternate.id, input(absent.id), settings)).code).toBe("SEAT_ALREADY_TAKEN");
    const atLarge = seat({ delegateType: "AT_LARGE" });
    expect(refusedWith(() => planCheckIn([atLarge, alternate], alternate.id, input(atLarge.id), settings)).code).toBe("SEAT_NOT_REGULAR");
    expect(refusedWith(() => planCheckIn([alternate], alternate.id, input("missing"), settings)).code).toBe("SEAT_NOT_FOUND");
  });

  it("never lets an at-large delegate, observer or regular delegate substitute", () => {
    const absent = seat();
    for (const type of ["AT_LARGE", "OBSERVER", "REGULAR"] as const) {
      const other = seat({ delegateType: type });
      expect(refusedWith(() => planCheckIn([absent, other], other.id, { mode: "IN_PERSON", standsInForId: absent.id }, settings)).code).toBe("NOT_AN_ALTERNATE");
    }
  });

  it("refuses to check in a regular delegate while an alternate is in their seat", () => {
    const absent = seat();
    const alternate = checkedIn({ delegateType: "ALTERNATE", standsInForId: absent.id });
    expect(refusedWith(() => planCheckIn([absent, alternate], absent.id, { mode: "IN_PERSON" }, settings)).code).toBe("ALREADY_REPRESENTED");
  });

  it("lets observers and at-large delegates check in without counting toward the quorum", () => {
    const observer = seat({ delegateType: "OBSERVER" });
    expect(planCheckIn([observer], observer.id, { mode: "IN_PERSON" }, settings)).toMatchObject({ kind: "CHECK_IN" });
    expect(computeQuorum([{ ...observer, checkedInAt: at(0) }], settings).regularPresent).toBe(0);
  });
});

describe("the station's search and the dashboard tables", () => {
  const rows = [
    seat({ firstName: "Avery", lastName: "Sample", churchName: "Maple Grove" }),
    seat({ firstName: "Blake", lastName: "Placeholder", churchName: "Elm Street", delegateType: "AT_LARGE" }),
    checkedIn({ firstName: "Casey", lastName: "Example", churchName: "Elm Street" }),
  ];

  it("searches name or church, and filters by status and type", () => {
    const filters = (params: Record<string, string>) => parseSeatFilters(params);
    expect(filterSeats(rows, filters({ q: "avery" })).map((row) => row.firstName)).toEqual(["Avery"]);
    expect(filterSeats(rows, filters({ q: "elm" })).map((row) => row.firstName)).toEqual(["Blake", "Casey"]);
    expect(filterSeats(rows, filters({ status: "checked-in" })).map((row) => row.firstName)).toEqual(["Casey"]);
    expect(filterSeats(rows, filters({ status: "pending", type: "AT_LARGE" })).map((row) => row.firstName)).toEqual(["Blake"]);
    expect(parseSeatFilters({ type: "nonsense", status: "nonsense" })).toMatchObject({ type: "", status: "" });
  });

  it("buckets check-ins by 15 minutes with a running total", () => {
    const buckets = checkInBuckets([seat({ checkedInAt: at(1) }), seat({ checkedInAt: at(14) }), seat({ checkedInAt: at(16) }), seat()]);
    expect(buckets.map((bucket) => [bucket.start.toISOString(), bucket.count, bucket.cumulative])).toEqual([
      ["2027-09-29T14:00:00.000Z", 2, 2],
      ["2027-09-29T14:15:00.000Z", 1, 3],
    ]);
  });

  it("lists churches by seats remaining, counting a seat an alternate fills as present", () => {
    const absent = seat({ churchName: "Elm Street" });
    const alternate = checkedIn({ delegateType: "ALTERNATE", churchName: "Elm Street", standsInForId: absent.id });
    const rowsByChurch = [...roster(3).map((row) => ({ ...row, churchName: "Maple Grove" })), absent, alternate, checkedIn({ delegateType: "AT_LARGE", churchName: "Zion" })];
    expect(churchProgress(rowsByChurch)).toEqual([
      { churchName: "Maple Grove", regularTotal: 3, present: 0, remaining: 3 },
      { churchName: "Elm Street", regularTotal: 1, present: 1, remaining: 0 },
    ]);
    expect(churchProgress(rowsByChurch, 1)).toHaveLength(1);
  });
});

describe("the checked-in export", () => {
  it("lists only checked-in delegates, oldest first, and guards names against formulas", () => {
    const rows = [
      seat({ firstName: "Pending", lastName: "Person" }),
      checkedIn({ firstName: "=cmd", lastName: "Later", checkedInAt: at(20), clickerNumber: 4 }),
      checkedIn({ firstName: "Eli", lastName: "First", checkedInAt: at(2), attendanceMode: "VIRTUAL", delegateType: "OBSERVER" }),
    ];
    const csv = toCsv(checkedInCsvRows(rows, delegateTypeLabels));
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe('"Last name","First name","Church","Area","Type","Attendance","Clicker number","Checked in at (Central)"');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('"First","Eli"');
    expect(lines[1]).toContain('"Observer","Present virtually",""');
    expect(lines[2]).toContain("\"'=cmd\"");
    expect(lines[2]).toContain('"Present in person","4",');
    expect(csv).not.toContain("Pending");
  });

  it("writes the check-in time in Central time, not UTC", () => {
    const winter = checkedIn({ firstName: "Wen", lastName: "Winter", checkedInAt: new Date("2027-01-15T18:30:00Z") });
    const summer = checkedIn({ firstName: "Sue", lastName: "Summer", checkedInAt: new Date("2027-07-15T18:30:00Z") });
    const lines = toCsv(checkedInCsvRows([winter, summer], delegateTypeLabels)).trim().split("\r\n");
    expect(lines[1]).toContain("2027-01-15, 12:30");
    expect(lines[2]).toContain("2027-07-15, 13:30");
  });
});

describe("request bodies", () => {
  it("accepts a check-in and refuses unknown fields", () => {
    expect(checkInSchema.parse({ delegateId: "d-1", mode: "IN_PERSON", clickerNumber: "5", standsInForId: null })).toMatchObject({ delegateId: "d-1" });
    expect(() => checkInSchema.parse({ delegateId: "d-1", mode: "IN_PERSON", extra: 1 })).toThrow();
    expect(() => checkInSchema.parse({ mode: "IN_PERSON" })).toThrow();
  });

  it("keeps the quorum percent to whole numbers from 1 to 100", () => {
    expect(settingsSchema.parse({ quorumPercent: 51, virtualAllowed: false })).toEqual({ quorumPercent: 51, virtualAllowed: false });
    for (const bad of [0, 101, 50.5, "51"]) expect(() => settingsSchema.parse({ quorumPercent: bad, virtualAllowed: true })).toThrow();
    expect(() => settingsSchema.parse({ quorumPercent: 51 })).toThrow();
  });

  it("needs the word RESET, in any case, to reset", () => {
    expect(isResetConfirmed("RESET")).toBe(true);
    expect(isResetConfirmed(" reset ")).toBe(true);
    for (const wrong of ["", "yes", "RESET ALL", "rest"]) expect(isResetConfirmed(wrong)).toBe(false);
    expect(() => resetSchema.parse({})).toThrow();
  });
});

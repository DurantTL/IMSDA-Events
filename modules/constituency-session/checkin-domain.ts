import { z } from "zod";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { normalizeKey } from "@/modules/constituency-session/domain";
import {
  ATTENDANCE_MODES,
  CLICKER_MAX,
  CLICKER_MIN,
  DEFAULT_QUORUM_PERCENT,
  MAJOR_FRACTION_MAX,
  MAJOR_FRACTION_MIN,
  QUORUM_PERCENT_MAX,
  QUORUM_PERCENT_MIN,
  RESET_CONFIRMATION,
  attendanceModeLabels,
  type AttendanceMode,
  DELEGATE_TYPES,
  type DelegateType,
} from "@/modules/constituency-session/shared";
import { formatPersonName } from "@/lib/person-name";
import { makeSearchMatcher } from "@/lib/search-match";

/**
 * The constituency session check-in and quorum rules (#2047, slice 2): who counts toward a quorum, when an alternate takes an
 * absent regular delegate's seat, which clicker numbers are free, and the figures on the quorum dashboard. Pure functions over
 * plain rows: no database, no clock (callers pass the rows and the settings). Delegate names are personal data and never leave
 * these functions except in the rows the caller passed in.
 */

export type SeatRow = {
  id: string;
  firstName: string;
  lastName: string;
  churchName: string;
  area: string;
  delegateType: DelegateType;
  checkedInAt: Date | null;
  attendanceMode: AttendanceMode | null;
  clickerNumber: number | null;
  /** For a checked-in alternate: the regular delegate whose seat this alternate takes. */
  standsInForId: string | null;
};

export type SessionSettings = {
  quorumPercent: number;
  virtualAllowed: boolean;
  /** Leftover members (1 to 24 of 25) that add a delegate; null until the conference sets it (#2047, slice 4). */
  majorFractionFrom: number | null;
  meetingOpenedAt: Date | null;
  meetingOpenedByUserId: string | null;
};

/** What an event with no settings row yet uses. */
export const DEFAULT_SESSION_SETTINGS: SessionSettings = {
  quorumPercent: DEFAULT_QUORUM_PERCENT,
  virtualAllowed: false,
  majorFractionFrom: null,
  meetingOpenedAt: null,
  meetingOpenedByUserId: null,
};

export type CheckInErrorCode =
  | "VIRTUAL_NOT_ALLOWED"
  | "INVALID_MODE"
  | "INVALID_CLICKER"
  | "CLICKER_IN_USE"
  | "NOT_AN_ALTERNATE"
  | "DELEGATE_NOT_FOUND"
  | "SEAT_NOT_FOUND"
  | "SEAT_NOT_REGULAR"
  | "SEAT_OTHER_CHURCH"
  | "SEAT_ALREADY_PRESENT"
  | "SEAT_ALREADY_TAKEN"
  | "ALREADY_REPRESENTED";

const sameChurch = (a: string, b: string) => normalizeKey(a) === normalizeKey(b);
export const isCheckedIn = (row: Pick<SeatRow, "checkedInAt">) => row.checkedInAt !== null;

/**
 * The alternates whose seat swap counts: checked in, an ALTERNATE, standing in for a REGULAR delegate of the same church who
 * is not checked in themselves. Keyed by the regular delegate's id. A pairing that stopped being valid after an edit (the
 * regular delegate was changed to another church or type) simply does not count: the seat is not double counted.
 */
export function validSeatPairs(rows: readonly SeatRow[]): Map<string, SeatRow> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const pairs = new Map<string, SeatRow>();
  for (const alternate of rows) {
    if (!alternate.standsInForId || !isCheckedIn(alternate) || alternate.delegateType !== "ALTERNATE") continue;
    const seat = byId.get(alternate.standsInForId);
    if (!seat || seat.delegateType !== "REGULAR" || isCheckedIn(seat) || !sameChurch(seat.churchName, alternate.churchName)) continue;
    if (!pairs.has(seat.id)) pairs.set(seat.id, alternate);
  }
  return pairs;
}

export type SeatStatus = "PENDING" | "CHECKED_IN" | "REPRESENTED";

/** One delegate's state on the check-in list. A regular delegate with an alternate in their seat is "represented", not checked in. */
export function seatStatus(row: SeatRow, pairs: ReadonlyMap<string, SeatRow>): SeatStatus {
  if (isCheckedIn(row)) return "CHECKED_IN";
  return row.delegateType === "REGULAR" && pairs.has(row.id) ? "REPRESENTED" : "PENDING";
}

/** The ceiling of total x percent / 100, in whole-number arithmetic. */
export function seatsNeeded(total: number, percent: number): number {
  return Math.floor((total * percent + 99) / 100);
}

/** Rounds down to one decimal in whole-number arithmetic, so 26 of 51 reads 50.9 and never reaches 51 before the quorum does. */
const percentDown = (part: number, whole: number) => (whole === 0 ? 0 : Math.floor((part * 1000) / whole) / 10);

export type QuorumSummary = {
  regularTotal: number;
  /** Regular delegates present, counting a seat an alternate fills once. */
  regularPresent: number;
  regularCheckedIn: number;
  regularRepresented: number;
  regularPending: number;
  percentPresent: number;
  quorumPercent: number;
  seatsNeeded: number;
  /** Seats still short of the threshold; 0 once it is met. */
  seatsShort: number;
  quorumMet: boolean;
  meetingDeclaredOpen: boolean;
  atLarge: { total: number; present: number };
  alternates: { total: number; present: number; standingIn: number };
  observers: { total: number; present: number };
  virtualPresent: number;
  /** Every checked-in delegate of any type who attended virtually (what turning virtual attendance off would strand). */
  virtualCheckedIn: number;
  inPersonPresent: number;
};

/**
 * The quorum figures. The denominator is the regular delegates; a regular delegate is present when checked in or when an
 * alternate sits in their seat (counted once). Delegates at large, observers, and alternates who are not in anyone's seat never
 * count toward the quorum.
 */
export function computeQuorum(rows: readonly SeatRow[], settings: SessionSettings): QuorumSummary {
  const pairs = validSeatPairs(rows);
  const regulars = rows.filter((row) => row.delegateType === "REGULAR");
  const regularCheckedIn = regulars.filter(isCheckedIn).length;
  const regularRepresented = regulars.filter((row) => !isCheckedIn(row) && pairs.has(row.id)).length;
  const regularPresent = regularCheckedIn + regularRepresented;
  const regularTotal = regulars.length;
  const needed = seatsNeeded(regularTotal, settings.quorumPercent);
  const present = (type: DelegateType) => rows.filter((row) => row.delegateType === type && isCheckedIn(row)).length;
  const total = (type: DelegateType) => rows.filter((row) => row.delegateType === type).length;
  // Presence by mode counts each seat once: a regular who checked in, or the alternate who sits in an absent regular's seat.
  const seatHolders = [...regulars.filter(isCheckedIn), ...pairs.values()];
  return {
    regularTotal,
    regularPresent,
    regularCheckedIn,
    regularRepresented,
    regularPending: regularTotal - regularPresent,
    percentPresent: percentDown(regularPresent, regularTotal),
    quorumPercent: settings.quorumPercent,
    seatsNeeded: needed,
    seatsShort: Math.max(0, needed - regularPresent),
    quorumMet: regularTotal > 0 && regularPresent >= needed,
    meetingDeclaredOpen: settings.meetingOpenedAt !== null,
    atLarge: { total: total("AT_LARGE"), present: present("AT_LARGE") },
    alternates: { total: total("ALTERNATE"), present: present("ALTERNATE"), standingIn: pairs.size },
    observers: { total: total("OBSERVER"), present: present("OBSERVER") },
    virtualPresent: seatHolders.filter((row) => row.attendanceMode === "VIRTUAL").length,
    virtualCheckedIn: rows.filter((row) => isCheckedIn(row) && row.attendanceMode === "VIRTUAL").length,
    inPersonPresent: seatHolders.filter((row) => row.attendanceMode !== "VIRTUAL").length,
  };
}

export type ChurchProgress = { churchName: string; regularTotal: number; present: number; remaining: number };

/** Regular seats by church: present (checked in or filled by an alternate) against remaining. Most remaining first, then name. */
export function churchProgress(rows: readonly SeatRow[], limit = 10): ChurchProgress[] {
  const pairs = validSeatPairs(rows);
  const byChurch = new Map<string, ChurchProgress>();
  for (const row of rows) {
    if (row.delegateType !== "REGULAR") continue;
    const key = normalizeKey(row.churchName);
    const entry = byChurch.get(key) ?? { churchName: row.churchName, regularTotal: 0, present: 0, remaining: 0 };
    entry.regularTotal += 1;
    if (isCheckedIn(row) || pairs.has(row.id)) entry.present += 1;
    entry.remaining = entry.regularTotal - entry.present;
    byChurch.set(key, entry);
  }
  return [...byChurch.values()]
    .sort((a, b) => b.remaining - a.remaining || a.churchName.localeCompare(b.churchName, "en", { sensitivity: "base" }))
    .slice(0, limit);
}

export type CheckInBucket = { start: Date; count: number; cumulative: number };

/** Check-ins of every type in buckets of `minutes` (15 by default), oldest first. Buckets with no check-in are left out. */
export function checkInBuckets(rows: readonly Pick<SeatRow, "checkedInAt">[], minutes = 15): CheckInBucket[] {
  const size = minutes * 60_000;
  const counts = new Map<number, number>();
  for (const row of rows) {
    if (!row.checkedInAt) continue;
    const start = Math.floor(row.checkedInAt.getTime() / size) * size;
    counts.set(start, (counts.get(start) ?? 0) + 1);
  }
  let cumulative = 0;
  return [...counts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([start, count]) => {
      cumulative += count;
      return { start: new Date(start), count, cumulative };
    });
}

// ---------------------------------------------------------------------------------------------
// The check-in station's search and filters
// ---------------------------------------------------------------------------------------------

export const SEAT_STATUS_FILTERS = ["pending", "checked-in"] as const;
export type SeatStatusFilter = (typeof SEAT_STATUS_FILTERS)[number] | "";
export type SeatFilters = { q: string; church: string; type: DelegateType | ""; status: SeatStatusFilter };

type Params = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === "string" ? value.trim().slice(0, 160) : "");

export function parseSeatFilters(params: Params): SeatFilters {
  const type = one(params.type);
  const status = one(params.status);
  return {
    q: one(params.q).slice(0, 120),
    church: one(params.church),
    type: (DELEGATE_TYPES as readonly string[]).includes(type) ? (type as DelegateType) : "",
    status: (SEAT_STATUS_FILTERS as readonly string[]).includes(status) ? (status as SeatStatusFilter) : "",
  };
}

export const hasSeatFilters = (filters: SeatFilters) => Boolean(filters.q || filters.church || filters.type || filters.status);

/** Search matches the name or the church; the other filters are exact. "Pending" means not checked in and not represented. */
export function filterSeats(rows: readonly SeatRow[], filters: SeatFilters): SeatRow[] {
  const matches = makeSearchMatcher(filters.q);
  const church = filters.church ? normalizeKey(filters.church) : "";
  const pairs = validSeatPairs(rows);
  return rows.filter((row) => {
    if (!matches([row.firstName, row.lastName, formatPersonName(row), formatPersonName(row, "sorted"), row.churchName])) return false;
    if (church && normalizeKey(row.churchName) !== church) return false;
    if (filters.type && row.delegateType !== filters.type) return false;
    const status = seatStatus(row, pairs);
    if (filters.status === "pending") return status === "PENDING";
    if (filters.status === "checked-in") return status !== "PENDING";
    return true;
  });
}

/** The absent regular delegates of the same church an alternate could take the seat of: not checked in and not already taken. */
export function freeSeatsFor(rows: readonly SeatRow[], alternate: Pick<SeatRow, "id" | "churchName">): SeatRow[] {
  const taken = new Set([...validSeatPairs(rows)].filter(([, holder]) => holder.id !== alternate.id).map(([seatId]) => seatId));
  return rows.filter((row) => row.delegateType === "REGULAR" && !isCheckedIn(row) && !taken.has(row.id) && sameChurch(row.churchName, alternate.churchName));
}

// ---------------------------------------------------------------------------------------------
// Checking one delegate in
// ---------------------------------------------------------------------------------------------

export class CheckInRuleError extends Error {
  constructor(message: string, public readonly code: CheckInErrorCode) {
    super(message);
    this.name = "CheckInRuleError";
  }
}

/** A clicker number typed or sent: blank means none. Whole numbers from 1 to 9999. */
export function parseClickerNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = typeof value === "number" ? value : /^\d+$/.test(String(value).trim()) ? Number(String(value).trim()) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < CLICKER_MIN || parsed > CLICKER_MAX) {
    throw new CheckInRuleError(`Enter a clicker number from ${CLICKER_MIN} to ${CLICKER_MAX}, or leave it blank.`, "INVALID_CLICKER");
  }
  return parsed;
}

export type CheckInInput = {
  mode: string;
  clickerNumber?: unknown;
  /** The absent regular delegate whose seat an alternate takes. */
  standsInForId?: string | null;
};

export type CheckInDecision =
  | { kind: "ALREADY_CHECKED_IN" }
  | { kind: "CHECK_IN"; mode: AttendanceMode; clickerNumber: number | null; standsInForId: string | null };

/**
 * Decides whether `delegateId` may be checked in and with what. Throws a `CheckInRuleError` with a plain-words message when a rule
 * stops it. Checking in someone who is already checked in is not an error: it changes nothing (a double tap counts once).
 * `rows` are every delegate of the event as they stand now.
 */
export function planCheckIn(rows: readonly SeatRow[], delegateId: string, input: CheckInInput, settings: Pick<SessionSettings, "virtualAllowed">): CheckInDecision {
  const delegate = rows.find((row) => row.id === delegateId);
  if (!delegate) throw new CheckInRuleError("That delegate is not on this list.", "DELEGATE_NOT_FOUND");
  if (isCheckedIn(delegate)) return { kind: "ALREADY_CHECKED_IN" };

  if (!(ATTENDANCE_MODES as readonly string[]).includes(input.mode)) {
    throw new CheckInRuleError("Choose whether the delegate is present in person or virtually.", "INVALID_MODE");
  }
  const mode = input.mode as AttendanceMode;
  if (mode === "VIRTUAL" && !settings.virtualAllowed) {
    throw new CheckInRuleError("Virtual attendance is not turned on for this meeting. Turn it on in the session settings first.", "VIRTUAL_NOT_ALLOWED");
  }

  const clickerNumber = parseClickerNumber(input.clickerNumber);
  if (clickerNumber !== null && rows.some((row) => row.id !== delegateId && row.clickerNumber === clickerNumber)) {
    throw new CheckInRuleError(`Clicker ${clickerNumber} is already given to another delegate. Pick a different number.`, "CLICKER_IN_USE");
  }

  const pairs = validSeatPairs(rows);
  if (delegate.delegateType === "REGULAR" && pairs.has(delegate.id)) {
    throw new CheckInRuleError("An alternate is already in this delegate's seat. Undo the alternate's check-in first.", "ALREADY_REPRESENTED");
  }

  let standsInForId: string | null = null;
  if (input.standsInForId) {
    if (delegate.delegateType !== "ALTERNATE") {
      throw new CheckInRuleError("Only an alternate can take another delegate's seat.", "NOT_AN_ALTERNATE");
    }
    const seat = rows.find((row) => row.id === input.standsInForId);
    if (!seat) throw new CheckInRuleError("The delegate whose seat this is could not be found.", "SEAT_NOT_FOUND");
    if (seat.delegateType !== "REGULAR") throw new CheckInRuleError("An alternate can only take the seat of a regular delegate.", "SEAT_NOT_REGULAR");
    if (!sameChurch(seat.churchName, delegate.churchName)) throw new CheckInRuleError("An alternate can only take the seat of a delegate from the same church.", "SEAT_OTHER_CHURCH");
    if (isCheckedIn(seat)) throw new CheckInRuleError("That delegate is already checked in, so the seat is not free.", "SEAT_ALREADY_PRESENT");
    if (pairs.has(seat.id) && pairs.get(seat.id)!.id !== delegateId) {
      throw new CheckInRuleError("Another alternate is already in that seat.", "SEAT_ALREADY_TAKEN");
    }
    standsInForId = seat.id;
  }
  return { kind: "CHECK_IN", mode, clickerNumber, standsInForId };
}

export const modeLabel = (mode: AttendanceMode | null) => (mode ? attendanceModeLabels[mode] : "Not recorded");

// ---------------------------------------------------------------------------------------------
// The checked-in export
// ---------------------------------------------------------------------------------------------

export const CHECKIN_CSV_HEADER = ["Last name", "First name", "Church", "Area", "Type", "Attendance", "Clicker number", "Checked in at (Central)"] as const;

/** One row per checked-in delegate, oldest check-in first, for `toCsv` (which guards every text cell against formulas). */
export function checkedInCsvRows(rows: readonly SeatRow[], typeLabels: Record<DelegateType, string>): Array<Array<string | number>> {
  const checkedIn = rows.filter(isCheckedIn).sort((a, b) => a.checkedInAt!.getTime() - b.checkedInAt!.getTime() || a.lastName.localeCompare(b.lastName));
  return [
    [...CHECKIN_CSV_HEADER],
    ...checkedIn.map((row) => [row.lastName, row.firstName, row.churchName, row.area, typeLabels[row.delegateType], modeLabel(row.attendanceMode), row.clickerNumber ?? "", formatInConferenceTime(row.checkedInAt!, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, zoneLabel: false }, "en-CA")]),
  ];
}

// ---------------------------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------------------------

export const checkInSchema = z.object({
  delegateId: z.string().trim().min(1, "Choose a delegate.").max(100),
  mode: z.string().max(20),
  clickerNumber: z.union([z.string().max(12), z.number(), z.null()]).optional(),
  standsInForId: z.string().max(100).nullable().optional(),
}).strict();

export const settingsSchema = z.object({
  quorumPercent: z.number({ message: "Enter the quorum as a whole percent." }).int("Enter the quorum as a whole percent.").min(QUORUM_PERCENT_MIN, `The quorum must be at least ${QUORUM_PERCENT_MIN} percent.`).max(QUORUM_PERCENT_MAX, `The quorum cannot be more than ${QUORUM_PERCENT_MAX} percent.`),
  virtualAllowed: z.boolean({ message: "Say whether virtual attendance counts." }),
  /** Absent leaves the saved rule alone; null blanks it. */
  majorFractionFrom: z.number({ message: "Enter a whole number of members, or leave it blank." }).int("Enter a whole number of members, or leave it blank.").min(MAJOR_FRACTION_MIN, `Enter ${MAJOR_FRACTION_MIN} to ${MAJOR_FRACTION_MAX}, or leave it blank.`).max(MAJOR_FRACTION_MAX, `Enter ${MAJOR_FRACTION_MIN} to ${MAJOR_FRACTION_MAX}, or leave it blank.`).nullable().optional(),
}).strict();
export type SessionSettingsForm = z.infer<typeof settingsSchema>;

export const resetSchema = z.object({ confirmation: z.string().max(40) }).strict();

/** The reset needs the word typed, in any letter case. */
export function isResetConfirmed(value: string): boolean {
  return value.trim().toUpperCase() === RESET_CONFIRMATION;
}

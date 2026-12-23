import { calendarDateIn } from "@/modules/calendar/domain";
import { clubYearMonths, isLockedForClub, isOnTime, monthNotDueForClub, reportMonthLabel } from "@/modules/club-reports/domain";

/**
 * Club portal usage numbers (#1560, ADR 0021). Pure counting over timestamps the club portal already stores: nothing
 * here is tracked per person, and nothing names a member, a child or an amount of money. A club is counted by its
 * organization id and shown by its club name only. Months are conference-time calendar months, "YYYY-MM".
 */

/** The parts of the club portal counted as "used", in the order the page lists them. */
export const CLUB_MODULES = [
  { key: "roster", label: "Roster", means: "A person was added to the roster." },
  { key: "monthlyRecords", label: "Monthly Records", means: "A Monthly Record was started or submitted." },
  { key: "forms", label: "Forms", means: "A club form was submitted, or the club made a form of its own." },
  { key: "orders", label: "Orders", means: "A supply order was placed." },
  { key: "messages", label: "Messages to families", means: "The club sent a message to its families or staff." },
  { key: "money", label: "Club money", means: "A charge was added or a dues charge was created." },
  { key: "health", label: "Health records", means: "A director saved or confirmed a health record. Only the fact of a save is counted, never what it holds. A record filled in through a family link is not counted." },
  { key: "registration", label: "Event registration", means: "An event registration was started (a draft) or submitted." },
] as const;

export type ClubModuleKey = (typeof CLUB_MODULES)[number]["key"];
export const clubModuleLabel = (key: ClubModuleKey) => CLUB_MODULES.find((module) => module.key === key)!.label;

/** One thing a club did: which club, which part of the portal, and when. No person is recorded. */
export type ClubSignal = { clubId: string; module: ClubModuleKey; at: Date };

/** Counted items for the forms and orders table: a form submitted, a reply to a club-made form, or an order placed. */
export type ClubItemKind = "formSubmitted" | "madeFormReply" | "orderPlaced";
export type ClubItem = { clubId: string; kind: ClubItemKind; at: Date };

export type AnalyticsClub = { id: string; name: string; joinedOn: string | null; replacedFrom?: string | null };

export const ACTIVE_WINDOW_DAYS = 90;
export const MONTHS_SHOWN = 12;

/** The twelve calendar months ending with the current one, oldest first. */
export function lastTwelveMonths(now: Date): string[] {
  const [year, month] = calendarDateIn(now).slice(0, 7).split("-").map(Number) as [number, number];
  return Array.from({ length: MONTHS_SHOWN }, (_, index) => {
    const offset = MONTHS_SHOWN - 1 - index;
    const total = year * 12 + (month - 1) - offset;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
  });
}

const monthOf = (at: Date) => calendarDateIn(at).slice(0, 7);

/** The first moment worth fetching: a day before the first month, so conference-time rounding never drops a row. */
export function windowStart(now: Date): Date {
  const [year, month] = lastTwelveMonths(now)[0]!.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 1, 1) - 24 * 60 * 60 * 1000);
}

export type ActiveMonthRow = {
  month: string;
  label: string;
  /** Clubs with at least one counted action that month. */
  active: number;
  /** Active clubs as a whole-number percent of all clubs, or null with no clubs. */
  percent: number | null;
  /** Clubs active in each part of the portal that month. */
  byModule: Record<ClubModuleKey, number>;
};

const emptyModules = (): Record<ClubModuleKey, number> => Object.fromEntries(CLUB_MODULES.map((module) => [module.key, 0])) as Record<ClubModuleKey, number>;

/** Clubs active in each month, overall and by part of the portal. `clubIds` limits the count to the listed clubs. */
export function activeClubsByMonth(signals: readonly ClubSignal[], months: readonly string[], clubIds: ReadonlySet<string>): ActiveMonthRow[] {
  const rows = new Map(months.map((month) => [month, { any: new Set<string>(), modules: new Map<ClubModuleKey, Set<string>>() }]));
  for (const signal of signals) {
    if (!clubIds.has(signal.clubId)) continue;
    const row = rows.get(monthOf(signal.at));
    if (!row) continue;
    row.any.add(signal.clubId);
    const set = row.modules.get(signal.module) ?? new Set<string>();
    set.add(signal.clubId);
    row.modules.set(signal.module, set);
  }
  return months.map((month) => {
    const row = rows.get(month)!;
    const byModule = emptyModules();
    for (const [key, set] of row.modules) byModule[key] = set.size;
    return { month, label: reportMonthLabel(month), active: row.any.size, percent: clubIds.size > 0 ? Math.round((row.any.size / clubIds.size) * 100) : null, byModule };
  });
}

export type ItemMonthRow = {
  month: string;
  label: string;
  formsSubmitted: number;
  clubsSubmittingForms: number;
  madeFormReplies: number;
  ordersPlaced: number;
  clubsOrdering: number;
};

/** Forms and orders per month: how many, and how many different clubs did them. */
export function itemsByMonth(items: readonly ClubItem[], months: readonly string[], clubIds: ReadonlySet<string>): ItemMonthRow[] {
  return months.map((month) => {
    const inMonth = items.filter((item) => clubIds.has(item.clubId) && monthOf(item.at) === month);
    const of = (kind: ClubItemKind) => inMonth.filter((item) => item.kind === kind);
    const clubs = (kind: ClubItemKind) => new Set(of(kind).map((item) => item.clubId)).size;
    return {
      month,
      label: reportMonthLabel(month),
      formsSubmitted: of("formSubmitted").length,
      clubsSubmittingForms: clubs("formSubmitted"),
      madeFormReplies: of("madeFormReply").length,
      ordersPlaced: of("orderPlaced").length,
      clubsOrdering: clubs("orderPlaced"),
    };
  });
}

export type ModuleUseRow = { key: ClubModuleKey; label: string; means: string; clubsLast90: number; clubsLast12Months: number; percentLast90: number | null };

/** Per part of the portal, clubs that used it in the last 90 days, fewest first (ties by name). */
export function moduleUsage(signals: readonly ClubSignal[], clubIds: ReadonlySet<string>, now: Date): ModuleUseRow[] {
  const cutoff = now.getTime() - ACTIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return CLUB_MODULES.map((module) => {
    const mine = signals.filter((signal) => signal.module === module.key && clubIds.has(signal.clubId));
    const recent = new Set(mine.filter((signal) => signal.at.getTime() > cutoff && signal.at.getTime() <= now.getTime()).map((signal) => signal.clubId));
    const year = new Set(mine.map((signal) => signal.clubId));
    return { key: module.key, label: module.label, means: module.means, clubsLast90: recent.size, clubsLast12Months: year.size, percentLast90: clubIds.size > 0 ? Math.round((recent.size / clubIds.size) * 100) : null };
  }).sort((left, right) => left.clubsLast90 - right.clubsLast90 || left.label.localeCompare(right.label));
}

export type ClubActivityRow = { id: string; name: string; lastActivityOn: string | null; modulesLast90: ClubModuleKey[] };

/** One row per club: its latest counted action (conference date) and the parts of the portal it used in the last 90 days. */
export function clubActivityRows(clubs: readonly AnalyticsClub[], signals: readonly ClubSignal[], now: Date): ClubActivityRow[] {
  const cutoff = now.getTime() - ACTIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const byClub = new Map<string, ClubSignal[]>();
  for (const signal of signals) {
    const list = byClub.get(signal.clubId);
    if (list) list.push(signal);
    else byClub.set(signal.clubId, [signal]);
  }
  return clubs.map((club) => {
    const mine = (byClub.get(club.id) ?? []).filter((signal) => signal.at.getTime() <= now.getTime());
    const latest = mine.reduce<Date | null>((best, signal) => (best === null || signal.at > best ? signal.at : best), null);
    const used = new Set(mine.filter((signal) => signal.at.getTime() > cutoff).map((signal) => signal.module));
    return { id: club.id, name: club.name, lastActivityOn: latest ? calendarDateIn(latest) : null, modulesLast90: CLUB_MODULES.filter((module) => used.has(module.key)).map((module) => module.key) };
  });
}

/** A Monthly Record as the counts need it: no totals, no honors, no people. */
export type RecordFact = { clubId: string; clubYear: string; reportMonth: string; status: "DRAFT" | "SUBMITTED"; firstSubmittedAt: Date | null; onTimePoints: number };

export type RecordMonthRow = {
  month: string;
  label: string;
  /** Clubs that owed a record for the month (a club that joined later owes none for earlier months unless it filed one). */
  due: number;
  submitted: number;
  onTime: number;
  late: number;
  /** Owed, not submitted, and past the due date. Null while the month is still open. */
  missing: number | null;
  /** Owed and not submitted yet, but the due date has not passed. Null once it has. */
  notYetDue: number | null;
  /** Whole percent of submitted records that were on time, or null with none submitted. */
  onTimePercent: number | null;
  closed: boolean;
  /** No record is owed because every club here files the Adventurer report that month. */
  adventurer?: boolean;
};

/** Whether a submitted record was on time: from when it was first submitted, else from the on-time points it holds. */
export function recordOnTime(record: Pick<RecordFact, "reportMonth" | "firstSubmittedAt" | "onTimePoints">): boolean {
  return record.firstSubmittedAt ? isOnTime(record.reportMonth, record.firstSubmittedAt) : record.onTimePoints > 0;
}

/** Monthly Records submitted against due for each month of a club year up to the current month. */
export function recordsByMonth(clubYear: string, clubs: readonly AnalyticsClub[], records: readonly RecordFact[], now: Date): RecordMonthRow[] {
  const current = monthOf(now);
  const inYear = records.filter((record) => record.clubYear === clubYear);
  return clubYearMonths(clubYear).filter((month) => month <= current).map((month) => {
    const forMonth = inYear.filter((record) => record.reportMonth === month);
    const filedBy = new Map(forMonth.map((record) => [record.clubId, record]));
    const due = clubs.filter((club) => !monthNotDueForClub(month, club.joinedOn, filedBy.has(club.id), club.replacedFrom));
    const dueIds = new Set(due.map((club) => club.id));
    const submitted = forMonth.filter((record) => record.status === "SUBMITTED" && dueIds.has(record.clubId));
    const onTime = submitted.filter(recordOnTime).length;
    const closed = isLockedForClub(month, now);
    const unfiled = due.length - submitted.length;
    return {
      month,
      label: reportMonthLabel(month),
      due: due.length,
      submitted: submitted.length,
      onTime,
      late: submitted.length - onTime,
      missing: closed ? unfiled : null,
      notYetDue: closed ? null : unfiled,
      onTimePercent: submitted.length > 0 ? Math.round((onTime / submitted.length) * 100) : null,
      closed,
      ...(due.length === 0 && clubs.length > 0 && clubs.every((club) => club.replacedFrom && month >= club.replacedFrom) ? { adventurer: true } : {}),
    };
  });
}

export type RecordYearRow = { clubYear: string; clubs: number; due: number; submitted: number; onTime: number; late: number; missing: number; onTimePercent: number | null };

/** The same counts for a whole club year, over the months whose due date has passed (an open month is left out, not counted missing). */
export function recordsByClubYear(clubYears: readonly string[], clubs: readonly AnalyticsClub[], records: readonly RecordFact[], now: Date): RecordYearRow[] {
  return clubYears.map((clubYear) => {
    const closed = recordsByMonth(clubYear, clubs, records, now).filter((row) => row.closed);
    const sum = (pick: (row: RecordMonthRow) => number) => closed.reduce((total, row) => total + pick(row), 0);
    const submitted = sum((row) => row.submitted);
    const onTime = sum((row) => row.onTime);
    return { clubYear, clubs: clubs.length, due: sum((row) => row.due), submitted, onTime, late: submitted - onTime, missing: sum((row) => row.missing ?? 0), onTimePercent: submitted > 0 ? Math.round((onTime / submitted) * 100) : null };
  });
}

/** Club years to compare: the current one and the two before it, newest first. */
export function clubYearsToShow(selected: string, current: string): string[] {
  const start = Number(current.slice(0, 4));
  const years = [0, 1, 2].map((back) => `${start - back}-${String((start - back + 1) % 100).padStart(2, "0")}`);
  return years.includes(selected) ? years : [selected, ...years];
}

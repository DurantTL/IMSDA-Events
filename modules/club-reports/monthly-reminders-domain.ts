import { ordinal } from "@/modules/event-scoring/domain";
import { isEmail } from "@/lib/field-validation";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { REPORT_DUE_DAY, formatDueDate, monthNotDueForClub, reportDueDate, reportMonthLabel } from "@/modules/club-reports/domain";

/**
 * The automatic Monthly Record reminder (#1895): the pure rules. When it is due, which clubs and people it goes to, and
 * exactly what each email says. No database, no clock and no secrets here, so what the sweep decides and what the
 * tests pin are the very same functions.
 *
 * Caleb decided on November 11, 2026 that this one reminder is sent automatically (no staff Send), on the 11th of each
 * month, to the director and deputy of each active Pathfinder club (not Adventurer clubs) whose previous month's record is not submitted. The owner later
 * added a friendly reminder to the same people on the 7th, before the due date. Each email names
 * the club and the month and links to the club's Monthly Record page. It never carries a child's or a Pathfinder's name.
 */

/** "10th": the due day as people read it. */
export const MONTHLY_RECORD_DUE_DAY_TEXT = ordinal(REPORT_DUE_DAY);

/** A reminder before the due date ("EARLY"), or after it ("OVERDUE"). */
export type ReminderKind = "EARLY" | "OVERDUE";

export const REMINDER_KIND_LABELS: Record<ReminderKind, string> = { EARLY: "Before due date", OVERDUE: "Overdue" };

/** The friendly reminder is due from this day of the month through the due day, in conference time. */
export const MONTHLY_RECORD_EARLY_REMINDER_DAY = 7;

/** "7th", as people read it. */
export const MONTHLY_RECORD_EARLY_REMINDER_DAY_TEXT = ordinal(MONTHLY_RECORD_EARLY_REMINDER_DAY);

/** The overdue reminder is due from this day of the month, in conference time: the day after the record is due (`REPORT_DUE_DAY`). */
export const MONTHLY_RECORD_REMINDER_DAY = REPORT_DUE_DAY + 1;

/** "11th": the reminder day as people read it, always from `REPORT_DUE_DAY`. */
export const MONTHLY_RECORD_REMINDER_DAY_TEXT = ordinal(MONTHLY_RECORD_REMINDER_DAY);

export type ReminderWindow = {
  /** The conference calendar date, "YYYY-MM-DD". */
  today: string;
  /** Which of the two reminders is due today. */
  kind: ReminderKind;
  /** The record month the reminder is about: the month before today's, "YYYY-MM". */
  reportMonth: string;
  /** The club year whose on/off switch governs this run (the club year of today's date). */
  switchClubYear: string;
  /** The club year the record month belongs to. */
  reportClubYear: string;
};

export function previousMonth(month: string) {
  const [year, number] = month.split("-").map(Number);
  return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, "0")}`;
}

function clubYearOfMonth(month: string) {
  return clubYearFor(new Date(`${month}-15T12:00:00Z`));
}

/**
 * Whether a reminder is due on this conference date, which one, and for which month. The early one is due from the 7th
 * through the due day (the 10th), the overdue one from the 11th to the end of the month, both only for the month
 * before: a sweep that first runs on the 8th or the 12th still sends it, and nothing is sent on the 1st to 6th, so an
 * older month is never caught up late. `today` is "YYYY-MM-DD" in conference time.
 */
export function reminderWindow(today: string): ReminderWindow | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const day = Number(today.slice(8, 10));
  if (day < MONTHLY_RECORD_EARLY_REMINDER_DAY) return null;
  const kind: ReminderKind = day < MONTHLY_RECORD_REMINDER_DAY ? "EARLY" : "OVERDUE";
  const reportMonth = previousMonth(today.slice(0, 7));
  return { today, kind, reportMonth, switchClubYear: clubYearOfMonth(today.slice(0, 7)), reportClubYear: clubYearOfMonth(reportMonth) };
}

export type ReminderClub = {
  id: string;
  name: string;
  /** The calendar day a club created through a new-club application joined, else null (#1410). */
  joinedOn: string | null;
  /** The status of its record for the month: null when there is none. */
  status: "DRAFT" | "SUBMITTED" | null;
  /** The record was submitted at least once (`firstSubmittedAt`), even if the club reopened it since to fix something. */
  everSubmitted?: boolean;
};

/** Only a SUBMITTED record counts as filed. A missing record and a draft (which includes a record the club reopened) do not. */
export function recordIsSubmitted(status: ReminderClub["status"]) {
  return status === "SUBMITTED";
}

/**
 * A club owes the month when it is active (the caller passes active clubs), had joined, and never submitted it. A record
 * that was submitted once and then reopened to fix something is not reminded: only never-submitted records are.
 */
export function clubOwesRecord(club: ReminderClub, reportMonth: string) {
  if (recordIsSubmitted(club.status) || club.everSubmitted) return false;
  return !monthNotDueForClub(reportMonth, club.joinedOn, club.status !== null);
}

export type ReminderGrant = {
  role: "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
  email: string | null | undefined;
  name: string;
};

export type ReminderRecipient = { email: string; name: string };

/** Directors and deputies only, with a usable address, one message per address (compared in lower case). */
export function reminderRecipients(grants: readonly ReminderGrant[]): ReminderRecipient[] {
  const seen = new Set<string>();
  const people: ReminderRecipient[] = [];
  for (const grant of grants) {
    if (grant.role !== "DIRECTOR" && grant.role !== "DEPUTY") continue;
    const email = (grant.email ?? "").trim().toLowerCase();
    if (!email || !isEmail(email) || seen.has(email)) continue;
    seen.add(email);
    people.push({ email, name: grant.name });
  }
  return people.sort((a, b) => a.email.localeCompare(b.email));
}

export function reminderIdempotencyKey(kind: ReminderKind, organizationId: string, reportMonth: string, email: string) {
  return `monthly-record-reminder${kind === "EARLY" ? "-early" : ""}:${organizationId}:${reportMonth}:${email}`;
}

export function summaryIdempotencyKey(reportMonth: string, accountId: string) {
  return `monthly-record-reminder-summary:${reportMonth}:${accountId}`;
}

export function recordsPageUrl(baseUrl: string, organizationId: string) {
  return new URL(`/account/clubs/${encodeURIComponent(organizationId)}/records`, baseUrl).toString();
}

export function reminderEmail(input: { kind: ReminderKind; directorName: string; clubName: string; reportMonth: string; recordsUrl: string }) {
  const month = reportMonthLabel(input.reportMonth);
  const due = formatDueDate(reportDueDate(input.reportMonth));
  const early = input.kind === "EARLY";
  const greeting = input.directorName.trim() ? `Hello ${input.directorName.trim()},` : "Hello,";
  return {
    subject: early ? `${input.clubName}: ${month} Monthly Record is due ${due}` : `${input.clubName}: ${month} Monthly Record is not submitted`,
    bodyText: [
      greeting,
      "",
      early
        ? `A friendly reminder: the ${month} Monthly Record for ${input.clubName} is due on ${due}. It has not been submitted yet.`
        : `The ${month} Monthly Record for ${input.clubName} has not been submitted yet. It was due on ${due}.`,
      "",
      `Open the Monthly Record page: ${input.recordsUrl}`,
      "",
      "If you already submitted it, thank you; it may have just crossed with this reminder.",
    ].join("\n"),
  };
}

export type ReminderSummaryCounts = {
  /** Clubs a reminder went out for, for this month. */
  reminded: number;
  /** Active Pathfinder clubs whose record for the month is submitted. */
  submitted: number;
  /** Every active Pathfinder club. */
  total: number;
};

export function summaryEmail(input: { reportMonth: string; counts: ReminderSummaryCounts }) {
  const month = reportMonthLabel(input.reportMonth);
  const { reminded, submitted, total } = input.counts;
  return {
    subject: `${month} Monthly Records: ${reminded} ${reminded === 1 ? "club" : "clubs"} reminded`,
    bodyText: [
      `Monthly Record reminders for ${month} went out this month.`,
      "",
      `Clubs reminded: ${reminded}`,
      `Clubs submitted: ${submitted}`,
      `Total clubs: ${total}`,
      "",
      "Pathfinder clubs only. Adventurer clubs are not reminded or counted.",
    ].join("\n"),
  };
}

/** One reminder of each kind per club per month and one summary per coordinator per month: the shape the claim guarantees. */
export type ReminderPlanEntry = {
  clubId: string;
  clubName: string;
  recipients: ReminderRecipient[];
};

/**
 * Who is reminded: the clubs that owe the month and have not been reminded for it, each with its recipients. A club
 * with nobody to email is left out and not logged, so a director added later still gets the reminder.
 */
export function planReminders(input: {
  clubs: readonly ReminderClub[];
  reportMonth: string;
  alreadyReminded: ReadonlySet<string>;
  grantsByClub: ReadonlyMap<string, readonly ReminderGrant[]>;
}): ReminderPlanEntry[] {
  return input.clubs
    .filter((club) => !input.alreadyReminded.has(club.id) && clubOwesRecord(club, input.reportMonth))
    .map((club) => ({ clubId: club.id, clubName: club.name, recipients: reminderRecipients(input.grantsByClub.get(club.id) ?? []) }))
    .filter((entry) => entry.recipients.length > 0)
    .sort((a, b) => a.clubName.localeCompare(b.clubName, "en-US") || a.clubId.localeCompare(b.clubId));
}

// --- The Clubs Administrator log table ---------------------------------------------------------------------------

export const REMINDER_LOG_SORT_COLUMNS = ["month", "club", "kind", "recipients", "sent"] as const;
export type ReminderLogColumn = typeof REMINDER_LOG_SORT_COLUMNS[number];
/** Newest first. */
export const REMINDER_LOG_DEFAULT_SORT = { key: "sent", dir: "desc" } as const;
export const REMINDER_LOG_PAGE_SIZE = 25;
export const REMINDER_LOG_PREFIX = "reminders";

/**
 * What turning the reminders on does right now, in the real dates, for the Clubs Administrator's switch. `today` is the
 * conference date. From the 7th the previous month's reminders go out on the next scheduled run (the friendly one through
 * the 10th, the overdue one from the 11th); before that, the first ones go out on the 7th.
 */
export function turnOnNote(today: string) {
  const window = reminderWindow(today);
  if (window) {
    const due = formatDueDate(reportDueDate(window.reportMonth));
    return `If you turn reminders on now, Pathfinder clubs that have not submitted the ${reportMonthLabel(window.reportMonth)} record (due ${due}) and haven't been reminded yet are emailed ${window.kind === "EARLY" ? "a friendly reminder " : ""}on the next scheduled run.`;
  }
  const month = /^\d{4}-\d{2}-\d{2}$/.test(today) ? previousMonth(today.slice(0, 7)) : null;
  return month
    ? `Nothing is sent until the ${MONTHLY_RECORD_EARLY_REMINDER_DAY_TEXT}. Then Pathfinder clubs that have not submitted the ${reportMonthLabel(month)} record (due ${formatDueDate(reportDueDate(month))}) are emailed a friendly reminder on the next scheduled run.`
    : "";
}

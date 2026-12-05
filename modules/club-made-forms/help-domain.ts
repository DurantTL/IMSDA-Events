import { toCsv } from "@/modules/reporting/csv";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { madeFormLinkStateLabel, type MadeFormLinkState, type MadeFormQuestion } from "@/modules/club-made-forms/domain";

/**
 * Help access for club-made forms (#2099), the pure parts: how long a grant lasts, whether it still counts, the audit
 * action names and the answers CSV. Nothing here reads the database. Audit rows hold ids only, never answer text.
 */

export const HELP_ACCESS_DEFAULT_DAYS = 14;
export const HELP_ACCESS_MAX_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export type MadeFormHelperKind = "AREA_COORDINATOR" | "STAFF";
export const madeFormHelperKindLabel: Record<MadeFormHelperKind, string> = { AREA_COORDINATOR: "Area Coordinator", STAFF: "Conference staff" };

/** Audit actions for help access, in the order the club reads them. */
export const HELP_AUDIT_ACTIONS = {
  GRANTED: "CLUB_MADE_FORM_HELP_GRANTED",
  REMOVED: "CLUB_MADE_FORM_HELP_REMOVED",
  VIEWED: "CLUB_MADE_FORM_HELP_VIEWED",
  CSV_DOWNLOADED: "CLUB_MADE_FORM_CSV_DOWNLOADED",
} as const;
export type HelpAuditAction = (typeof HELP_AUDIT_ACTIONS)[keyof typeof HELP_AUDIT_ACTIONS];
export const HELP_AUDIT_ACTION_LIST: readonly string[] = Object.values(HELP_AUDIT_ACTIONS);

export const helpAuditActionText: Record<HelpAuditAction, string> = {
  CLUB_MADE_FORM_HELP_GRANTED: "Gave access",
  CLUB_MADE_FORM_HELP_REMOVED: "Removed access",
  CLUB_MADE_FORM_HELP_VIEWED: "Opened the answers",
  CLUB_MADE_FORM_CSV_DOWNLOADED: "Downloaded the CSV",
};

/** Where a grant ends: null means "until the club removes it". `days` must be a whole number from 1 to 30. */
export function helpAccessEnd(now: Date, days: number | null): Date | null {
  return days === null ? null : new Date(now.getTime() + days * DAY_MS);
}

export type HelpGrantState = "ACTIVE" | "ENDED" | "REMOVED";

/** The one rule for "does this grant still count": not removed, and not past its end by the server's clock. */
export function helpGrantState(grant: { revokedAt: Date | null; expiresAt: Date | null }, now: Date): HelpGrantState {
  if (grant.revokedAt) return "REMOVED";
  if (grant.expiresAt && grant.expiresAt <= now) return "ENDED";
  return "ACTIVE";
}

export const helpGrantStateLabel: Record<HelpGrantState, string> = { ACTIVE: "Active", ENDED: "Ended", REMOVED: "Removed" };

type CsvMember = { name: string; state: MadeFormLinkState; answeredAt: string | null; reply: { paid: boolean; rows: Array<{ label: string; value: string }> } | null };

/**
 * The answers as a CSV: one row per member who was sent the form, then one column per question. Cells go through the
 * formula-safe escaper in `toCsv`. A member who has not answered has empty answer cells.
 */
export function madeFormCsv(form: { name: string; questions: readonly MadeFormQuestion[] }, members: readonly CsvMember[]): string {
  const header = ["Member", "Status", "Answered on", "Paid", ...form.questions.map((question) => question.label)];
  const rows = members.map((member) => [
    member.name,
    madeFormLinkStateLabel[member.state],
    // The date in conference time, as the page shows it, as YYYY-MM-DD.
    member.answeredAt ? formatInConferenceTime(member.answeredAt, { year: "numeric", month: "2-digit", day: "2-digit" }, "en-CA") : "",
    member.reply ? (member.reply.paid ? "Yes" : "No") : "",
    ...form.questions.map((_, index) => {
      const value = member.reply?.rows[index]?.value ?? "";
      return value === "No answer" ? "" : value;
    }),
  ]);
  return toCsv([header, ...rows]);
}

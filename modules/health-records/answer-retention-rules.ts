import {
  DEFAULT_HEALTH_RETENTION_PERIODS,
  computeSnapshotExpiry,
  snapshotExpired,
  type HealthRetentionPeriods,
  type SnapshotAgeBasis,
  type SnapshotExpiryInput,
} from "@/modules/health-records/snapshot-retention";

/**
 * The dry-run retention report for health-type form answers (#2140). Pure rules only: no database, no answer values.
 * A record's keep-until day follows the same rules as sealed copies (a minor on the event's first day: the 26th birthday;
 * an adult: 5 years after the event; unknown age: the longer), using the live #2139 periods. Nothing here clears or
 * deletes anything; the report only counts.
 */

/** The audit action the daily report writes, and how often it runs (hours): the same pace as the sealed copy deletion. */
export const ANSWER_RETENTION_REPORT_ACTION = "HEALTH_ANSWER_RETENTION_REPORT";
export const ANSWER_RETENTION_REPORT_ENTITY_TYPE = "HealthAnswerRetention";
/** The most events listed one by one in the audit row; the totals always cover every event. */
export const ANSWER_RETENTION_REPORT_EVENT_CAP = 200;
/** The key used for club form answers in the by-event counts: they belong to a club year, not an event. */
export const CLUB_FORMS_BUCKET = "club-forms";

/**
 * The live-mode switch. OFF unless `HEALTH_ANSWER_RETENTION_LIVE` is exactly "on". Only the dry run is built: when the
 * switch is on, the report step refuses to run and nothing is cleared. A later issue builds the live mode.
 */
export function healthAnswerRetentionLiveRequested(env: Record<string, string | undefined> = process.env): boolean {
  return env.HEALTH_ANSWER_RETENTION_LIVE === "on";
}

export type AnswerRecordFacts = SnapshotExpiryInput & {
  /** A hold on the person or the event covers this record. */
  held: boolean;
};

export type AnswerRecordOutcome = {
  ageBasis: SnapshotAgeBasis;
  /** Past its keep-until day and grace days. */
  expired: boolean;
  held: boolean;
  /** Expired and not held: what a live job would clear. */
  dueNow: boolean;
  /** Expired but protected by a hold. */
  skippedHeld: boolean;
  expiresOn: string;
};

/** Works out one record's keep-until day and whether it is due, from dates and ages only. */
export function classifyAnswerRecord(
  facts: AnswerRecordFacts,
  now: Date,
  periods: Pick<HealthRetentionPeriods, "minorKeepUntilAge" | "adultYearsAfterEvent" | "graceDays"> = DEFAULT_HEALTH_RETENTION_PERIODS,
): AnswerRecordOutcome {
  const expiry = computeSnapshotExpiry(facts, periods);
  const expired = snapshotExpired(expiry.expiresAt, now);
  return {
    ageBasis: expiry.ageBasis,
    expired,
    held: facts.held,
    dueNow: expired && !facts.held,
    skippedHeld: expired && facts.held,
    expiresOn: expiry.expiresOn,
  };
}

export type AnswerCounts = { checked: number; dueNow: number; skippedHeld: number; unknownAge: number };

export const emptyCounts = (): AnswerCounts => ({ checked: 0, dueNow: 0, skippedHeld: 0, unknownAge: 0 });

export function addToCounts(counts: AnswerCounts, outcome: Pick<AnswerRecordOutcome, "ageBasis" | "dueNow" | "skippedHeld">) {
  counts.checked += 1;
  if (outcome.dueNow) counts.dueNow += 1;
  if (outcome.skippedHeld) counts.skippedHeld += 1;
  if (outcome.ageBasis === "UNKNOWN") counts.unknownAge += 1;
}

/** Counts per bucket (an event id, or the club forms bucket), plus the total. Counts only. */
export class AnswerRetentionTally {
  readonly total = emptyCounts();
  readonly registrations = emptyCounts();
  readonly clubForms = emptyCounts();
  private readonly byBucket = new Map<string, AnswerCounts>();

  add(kind: "registration" | "clubForm", bucket: string, outcome: Pick<AnswerRecordOutcome, "ageBasis" | "dueNow" | "skippedHeld">) {
    addToCounts(this.total, outcome);
    addToCounts(kind === "registration" ? this.registrations : this.clubForms, outcome);
    const counts = this.byBucket.get(bucket) ?? emptyCounts();
    addToCounts(counts, outcome);
    this.byBucket.set(bucket, counts);
  }

  /** The buckets with the most records due first, then by id, capped. */
  summary() {
    const all = [...this.byBucket.entries()]
      .map(([eventId, counts]) => ({ eventId, ...counts }))
      .sort((a, b) => b.dueNow - a.dueNow || b.checked - a.checked || a.eventId.localeCompare(b.eventId));
    return { byEvent: all.slice(0, ANSWER_RETENTION_REPORT_EVENT_CAP), byEventTruncated: all.length > ANSWER_RETENTION_REPORT_EVENT_CAP, bucketsCounted: all.length };
  }
}

/** The latest report as the system administrator page shows it: counts and event ids only. */
export type AnswerRetentionReportView = {
  ranAt: Date;
  periods: { minorKeepUntilAge: number; adultYearsAfterEvent: number; graceDays: number } | null;
  total: AnswerCounts;
  registrations: AnswerCounts;
  clubForms: AnswerCounts;
  byEvent: Array<AnswerCounts & { eventId: string }>;
  byEventTruncated: boolean;
};

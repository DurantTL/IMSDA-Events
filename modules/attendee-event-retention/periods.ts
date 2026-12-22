/**
 * How long the attendee event tools (#87) keep what people gave them (owner decision, 2026-12-22). Pure and safe for
 * client components. Each period counts from the event's end (`event-end.ts`). Blocks are kept while the account exists.
 */
export const SHARED_CARD_RETENTION_DAYS = 90;
export const NETWORKING_RETENTION_DAYS = 30;
/** Counted from the later of the event's end and the day the report was made. Open reports too. */
export const SAFETY_REPORT_RETENTION_YEARS = 1;

/** Nothing of an event is deleted until this long after its dates were last changed, so a wrong date can be put right. */
export const DATE_CHANGE_GRACE_DAYS = 7;

const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

/** A card is due for deletion once its event ended at or before this. */
export const sharedCardCutoff = (now: Date) => daysBefore(now, SHARED_CARD_RETENTION_DAYS);
/** A profile or meeting request is due once its event ended at or before this. */
export const networkingCutoff = (now: Date) => daysBefore(now, NETWORKING_RETENTION_DAYS);
/** A date change made after this still holds deletion back. */
export const dateChangeGraceCutoff = (now: Date) => daysBefore(now, DATE_CHANGE_GRACE_DAYS);
/** A report is due once it was made, and its event ended, at or before this. */
export function safetyReportCutoff(now: Date) {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - SAFETY_REPORT_RETENTION_YEARS);
  return cutoff;
}

export const SHARED_CARD_RETENTION_TEXT = `Shared cards and follow-up notes are deleted ${SHARED_CARD_RETENTION_DAYS} days after the event ends.`;
export const NETWORKING_RETENTION_TEXT = `Profiles and meeting requests are deleted ${NETWORKING_RETENTION_DAYS} days after the event ends.`;
export const SAFETY_REPORT_RETENTION_TEXT = `Safety reports are kept for ${SAFETY_REPORT_RETENTION_YEARS} year after the event ends, or after the report if that is later.`;
export const BLOCK_RETENTION_TEXT = "Blocks stay while you have an account.";

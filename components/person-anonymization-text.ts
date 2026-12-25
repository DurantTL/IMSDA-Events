/** Wording shared by the anonymize screen's server page and its client form. */

/** A warning about records merged with this one that still hold personal details; call it only when there are some. */
export function mergedRecordsText(merged: { count: number; formFiles: number }) {
  const records = merged.count === 1 ? "1 other record is merged with this person and is" : `${merged.count} other records are merged with this person and are`;
  return `${records} not anonymized. Anonymize each one too. Uploaded form files on their registrations: ${merged.formFiles}.`;
}

type RecordCounts = { parentSignups: number; parentInvitations: number; contacts: number; healthRecords: number };
export type RecordSummary = { removed: RecordCounts; kept: RecordCounts; healthLinks: number };

/** One line for each kind of club record, in the order the screen lists them. */
export function recordCountLines(counts: RecordCounts) {
  return [
    `Parent sign-ups: ${counts.parentSignups}`,
    `Parent sign-up invitations: ${counts.parentInvitations}`,
    `Roster guardian, parent and member contacts: ${counts.contacts}`,
    `Health records: ${counts.healthRecords}`,
  ];
}

export function hasKeptRecords(counts: RecordCounts) {
  return Object.values(counts).some((count) => count > 0);
}

/** What happened to the person's club records, after confirming. */
export function recordResultText(summary: RecordSummary) {
  const total = (counts: RecordCounts) => Object.values(counts).reduce((sum, count) => sum + count, 0);
  return [
    `Removed ${total(summary.removed)} club ${total(summary.removed) === 1 ? "record" : "records"}.`,
    summary.healthLinks > 0 ? `Turned off open health links: ${summary.healthLinks}.` : "",
    total(summary.kept) > 0 ? `Kept on a legal hold: ${recordCountLines(summary.kept).filter((line) => !line.endsWith(": 0")).join("; ")}.` : "",
  ].filter(Boolean).join(" ");
}

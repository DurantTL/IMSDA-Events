/** Wording shared by the anonymize screen's server page and its client form. */

/** A warning about records merged with this one that still hold personal details; call it only when there are some. */
export function mergedRecordsText(merged: { count: number; formFiles: number }) {
  const records = merged.count === 1 ? "1 other record is merged with this person and is" : `${merged.count} other records are merged with this person and are`;
  return `${records} not anonymized. Anonymize each one too. Uploaded form files on their registrations: ${merged.formFiles}.`;
}

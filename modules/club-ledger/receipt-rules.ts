/**
 * Paper receipt uploads on the club ledger (#1693, piece 3), pure: the limits and plain wording the page and the routes
 * share. The checks that need the file's bytes are in `receipts.ts`.
 */

/** Well under the event asset cap (25 MB): a phone photo or a scanned page is a few MB. */
export const CLUB_LEDGER_RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
/** Room for the multipart boundary and part headers around one file at the size limit. */
export const CLUB_LEDGER_RECEIPT_BODY_OVERHEAD_BYTES = 64 * 1024;
export const CLUB_LEDGER_RECEIPT_MAX_LABEL = "10 MB";
/** For the file picker. The server checks the real type from the bytes; this only narrows what the picker offers. */
export const CLUB_LEDGER_RECEIPT_ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";
/** The partition under the shared asset storage root; the file names inside it are generated. */
export const CLUB_LEDGER_RECEIPT_PARTITION = "club-ledger-receipts";
export const CLUB_LEDGER_RECEIPT_NAME_MAX = 120;

export type ClubLedgerReceiptFileCode = "FILE_REQUIRED" | "FILE_EMPTY" | "FILE_TOO_LARGE" | "FILE_TYPE_NOT_ALLOWED";

export const clubLedgerReceiptFileMessages: Record<ClubLedgerReceiptFileCode, string> = {
  FILE_REQUIRED: "Choose a photo or PDF of the receipt.",
  FILE_EMPTY: "That file is empty. Choose the photo or PDF again.",
  FILE_TOO_LARGE: `That file is too large. Receipts can be up to ${CLUB_LEDGER_RECEIPT_MAX_LABEL}.`,
  FILE_TYPE_NOT_ALLOWED: "That file type isn't allowed. Choose a JPG, PNG or WebP photo, or a PDF.",
};

/**
 * The one switch for automatic receipt expiry. OFF unless `CLUB_LEDGER_RECEIPT_EXPIRY` is exactly "on" (any other value, or
 * unset, is off). While off the sweep deletes nothing (it only counts what would be due), and the "no longer kept"
 * refusals and the keep-time note are not applied. Receipts are in no export, so deletion stays off until Treasury confirms
 * where the official receipt copies are kept and approves a cutoff for existing files (docs/CLUB-LEDGER-RECEIPTS.md).
 */
export function clubLedgerReceiptExpiryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CLUB_LEDGER_RECEIPT_EXPIRY === "on";
}

/**
 * How long a receipt is kept (#1693). A receipt is a financial paper for the club year its line belongs to (the year of the
 * line's date), not a health record. It is kept through that year plus this many days, so the year-end summary and the
 * church treasurer's review can use it, and is then deleted. Owner-chosen; a change applies to every receipt still held.
 */
export const CLUB_LEDGER_RECEIPT_GRACE_DAYS = 90;

/**
 * The last line year whose receipts are past their keep time on `today` (YYYY-MM-DD, conference date): a year Y is
 * expired once Dec 31 of Y plus the grace days is behind us.
 */
export function clubLedgerReceiptsExpiredThroughYear(today: string): number {
  const [year, month, day] = today.split("-").map(Number);
  const earlier = new Date(Date.UTC(year, month - 1, day - CLUB_LEDGER_RECEIPT_GRACE_DAYS));
  return earlier.getUTCFullYear() - 1;
}

/** Whether a line dated `occurredOn` (YYYY-MM-DD) has a receipt that is past its keep time on `today`. */
export function isClubLedgerReceiptExpired(occurredOn: string, today: string): boolean {
  return Number(occurredOn.slice(0, 4)) <= clubLedgerReceiptsExpiredThroughYear(today);
}

/** Why a receipt can't be attached to, or kept on, a line dated `occurredOn`: its year's receipts are past their keep time. */
export function receiptExpiredMessage(occurredOn: string): string {
  return `Receipts for ${occurredOn.slice(0, 4)} are no longer kept.`;
}

/** Shown only while automatic expiry is on. */
export const clubLedgerReceiptKeepNotice = `A receipt is kept for the year of its line, plus ${CLUB_LEDGER_RECEIPT_GRACE_DAYS} days, and then deleted. The ledger line stays.`;

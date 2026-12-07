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

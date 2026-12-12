# Club ledger receipt uploads (#1693, piece 3)

The optional club ledger (switched on per club in Club settings, off by default) lets the club's director and deputy attach
one photo or PDF of a paper receipt to a ledger line, mainly money-out lines. Nothing changes for a club that has not
switched the ledger on.

## What a person sees

On the ledger page each line has **Attach receipt** (a JPG, PNG or WebP photo, or a PDF, up to 10 MB). A line with a
receipt shows **Attached receipt** (opens the file in a new tab; a PDF downloads) and **Remove receipt** (asks first). To
replace a receipt, remove it and attach the new one. Wrong type, too large and empty files each get a plain message. A
voided line keeps its receipt, which can still be opened or removed, but a new one can't be attached to it. The printable
receipt and year-end summary do not include the image.

## Who can use it

Only the club's director and deputy (the same `editProfile` capability as the ledger), and staff acting as the club's
director. A registrar or reporter gets a refusal; another club, an Area Coordinator, staff without an act-as and a person
signed out get nothing. A club with the ledger off gets "not found".

## How it is stored and served

- Columns `receipt*` on `ClubLedgerEntry` (migration `20270201300000_club_ledger_receipt_files`, additive, all optional):
  the generated storage key, the sanitized original name (a label only), the verified type, size and SHA-256.
- The file is in the shared asset storage (`modules/events/asset-storage.ts`) under
  `ASSET_STORAGE_DIR/club-ledger-receipts/<clubId>/<generated name>`. The uploader's file name never becomes a path.
- The type comes from the file's bytes (JPEG, PNG, WebP, PDF; SVG and anything else is refused) and must agree with the
  type the browser claims. HEIC is not accepted; phones normally convert a photo to JPEG when a page asks for one.
- The only way to read a file is `GET /api/attendee/clubs/<clubId>/ledger/<lineId>/receipt`, which checks the club role and
  the feature on every request and looks the line up inside that club. The response carries the verified type,
  `Content-Disposition`, `X-Content-Type-Options: nosniff`, a sandboxing content security policy and
  `Cache-Control: private, no-store`.
- `POST` (field `file`, multipart) attaches; `DELETE` removes. Both are rate limited with the ledger's other writes.

## Records and retention

Adding and removing a receipt each write an audit entry (`CLUB_LEDGER_RECEIPT_ADDED`, `_REPLACED`, `_REMOVED`) with
club, line, size and type or nothing more, never the file name. Opening a receipt is audited too (`CLUB_LEDGER_RECEIPT_VIEWED`,
ids and type only); if that record can't be written the file is not sent. Removing or replacing deletes the old file.

A receipt is a financial paper, not a health record. **Automatic deletion is off by default.** It runs only when the server has
`CLUB_LEDGER_RECEIPT_EXPIRY=on` (read in one place, `clubLedgerReceiptExpiryEnabled` in `modules/club-ledger/receipt-rules.ts`; unset,
empty or any other value means off; see `.env.example`).

While it is off (the default):

- The scheduled sweep (`deleteExpiredClubLedgerReceipts`) deletes nothing. It only counts the receipts that would be due and returns
  `{ deleted: 0, failed: 0, wouldDelete: N }` in the sweep result. No ids, names or files are listed or logged.
- Every receipt stays stored, and stays downloadable (each open still audited as `CLUB_LEDGER_RECEIPT_VIEWED`), whatever year its
  line is dated, and whether or not the club has the ledger switched on.
- Attach, Replace and a date change are allowed on lines of any year (no "no longer kept" refusal), and the page shows no keep-time note.

Do not switch it on until Treasury confirms where the official receipt copies are kept and approves a cutoff for existing files.
Receipts are in no export or the year-end summary, so once deleted a file is gone.

When it is on, a receipt is kept for the year of its line's date plus `CLUB_LEDGER_RECEIPT_GRACE_DAYS` (90 days, in
`modules/club-ledger/receipt-rules.ts`; owner-chosen, change it there), then the scheduled sweep deletes the file, clears the receipt
fields and audits `CLUB_LEDGER_RECEIPT_EXPIRED`, a batch at a time. The ledger line stays. It runs even if the club has switched the
ledger off. Attach, Replace and a date change into an expired year are refused (`RECEIPT_EXPIRED`), Attach and Replace are hidden on
such lines, and the page shows the keep-time note. Receipts are never in exports, the printable receipt, the year-end summary, emails or logs.

## What Caleb must provide on the server

Nothing new. Receipts use the same storage directory as event files and message files: `ASSET_STORAGE_DIR`, which Compose
and `deploy/xcloud` set to `/app/storage/event-assets` on the persistent `imsda_events_assets` volume. Receipts therefore
survive a redeploy and are in the nightly assets backup. Confirm that volume is still mounted and backed up, because a
receipt photo is the only copy of the paper receipt once the paper is thrown away.

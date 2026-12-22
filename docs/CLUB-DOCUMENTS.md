# Club documents (#1708)

An optional club feature (`club-documents`), **off by default**. A club's director or deputy switches it on in Club settings;
it then gets a tile on the Club tools tab and a Documents page. A club that never switches it on sees nothing new, and
switching it off hides the page but keeps the files.

## What a person sees

On `/account/clubs/<clubId>/documents` the director or deputy can upload a file (PDF, PNG, JPEG or WebP, up to 10 MB), see the
club's files with their type, size and date, download one, and delete one (after a confirmation). The page shows how much of
the club's 100 MB is used and says plainly not to upload medical or children's records.

## Who can use it

Only the club's director and deputy (the `editProfile` capability), and staff acting as the club's director through the
staff act-as flow. A registrar and a reporter get a refusal; another club, an Area Coordinator, staff without an act-as and a
person signed out get nothing; a club with the feature off gets "not found". No other role has a way in, and there is no
public or shared link: every download checks the role and the feature, and the file is looked up inside the club.

## What is reused from form uploads (#151)

- Storage: `modules/events/asset-storage.ts`, in `ASSET_STORAGE_DIR/club-documents/<clubId>/<generated name>`. The uploader's
  file name never becomes a path; it is kept as a sanitized label (`safeDisplayName`).
- Type and size from the bytes: `verifyFormUploadBytes` with the form uploads' allowed types (`FORM_UPLOAD_ALLOWED_TYPES`: PDF,
  PNG, JPEG, WebP; never SVG) and per-file limit (`FORM_UPLOAD_MAX_BYTES`, 10 MB). A claimed type that disagrees with the
  bytes is refused.
- The scanner hook: `formUploadScanner` (`modules/form-uploads/scan.ts`); none is connected.
- Download safety: `eventAssetResponse` as an attachment (verified type, `nosniff`, a sandboxing CSP), plus
  `Cache-Control: private, no-store`.

## Limits

- 10 MB for one file; **100 MB** for all of a club's files; at most **100** files. Checked before the bytes are written and
  again under a per-club lock when the row is saved, so uploads sent together cannot pass them.
- Rate limited with `checkClubDocumentsRateLimit`.

## Records and retention

Each upload, download and delete is audited (`CLUB_DOCUMENT_ADDED`, `CLUB_DOCUMENT_DOWNLOADED`, `CLUB_DOCUMENT_DELETED`) with the
club, the file's type and size and who did it, never the file name or contents (the form upload audits do not carry the name
either). If the download record can't be written the file is not sent. Switching the feature on or off is audited with the
club's other feature switches.

A file is kept until the club deletes it. Nothing expires it, and the event-year sweep for form uploads does not touch it.
Deleting a file deletes the row and then the stored file.

## Storage and backup

Files are in the assets volume, so they are backed up and restored with the other uploaded files (`docs/BACKUPS.md`). A
file deleted in the app can remain in backups until those expire. Deleting a whole club (Organizations, delete) deletes its rows, and the stored files are deleted after the deletion commits;
the deletion check shows how many documents will go.

## Not included

No sharing with another club, the conference or an Area Coordinator; no folders, labels or versions; no Word or Excel files
(only the form uploads' types); no health or children's records (the page says so, but nothing scans for them).

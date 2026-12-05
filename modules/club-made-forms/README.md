# Club-made forms (#2098)

A club's director builds a form of the club's own (a camp-out sign-up, shirt sizes, a survey), sends it to chosen
families by private link and reads the answers and totals.

## Who can read answers

Only a real director or deputy of the club that owns the form, signed in with their own account.

- Not another club's director or deputy (the form is "not found").
- Not an Area Coordinator, conference staff or a system administrator.
- Not staff acting as the director. Every function here refuses a viewer whose actor is `STAFF_ACTING`, for reading,
  building and sending alike (`access.ts`, `madeFormsLeaderOnly`).

Nobody outside the club opens an answer unless the club asks for help and gives access (#2099, below).

## Asking for help (#2099)

A director or deputy picks ONE person for ONE sent form: an Area Coordinator whose ministry covers the club, or an active
staff member. The grant lasts 1 to 30 days (14 by default) or until the club removes it. One helper at a time.

- `help-access.ts` is the only reader of `ClubMadeFormHelpGrant`. Every helper read (`openSharedMadeForm`, the helper CSV,
  the "Shared with you" list) finds a live grant on the server: not removed, `expiresAt` later than the server's own clock
  on that request, and the person still an Area Coordinator of the club's ministry or active staff. Anything else is
  "not found". A system administrator or Clubs Administrator has no access without a grant that names them.
- Helpers are read only: no Paid tick, no send, no close. They see the form's questions, who answered, totals and each
  reply, and can download the CSV.
- The CSV (`help-domain.ts`, `madeFormCsv`) goes through the shared formula-safe `toCsv`. Downloads are POSTs.
- The audit log (`CLUB_MADE_FORM_HELP_GRANTED`, `_REMOVED`, `_HELP_VIEWED`, `CLUB_MADE_FORM_CSV_DOWNLOADED`) holds ids and a
  row count only. The director reads it on the answers page; names are looked up when it is shown.
- Helper pages: `/account/area-clubs/shared-forms` (coordinators) and `/home/shared-forms` (staff). The menu link shows only
  while a live grant exists; it is chrome, and the pages and routes check again.

## Who a form is sent to

Chosen from this year's active roster. A youth or underage member's link goes to the first parent or guardian with a valid
email, else the first emergency contact with one. An adult (staff, volunteer, any other type) gets it at their own email:
the roster contact email, else the email on their person record, the same two places club messages read. A member with no
email on file is listed as "No email on file" and skipped. The parent page says "For: <name>" for either. A link stops
working if the member is no longer active on the roster.

## Why separate tables

Club-made forms use their own tables (`ClubMadeForm`, `ClubMadeFormLink`, `ClubMadeFormReply`), not the conference
`ClubFormTemplate`, `ClubFormSubmission` or `ClubFormLink`. Many readers list those tables for Area Coordinators and
staff, and a missed filter would show a club's answers to people outside it. Nothing in the conference club forms
admin, exports, the public Club forms page or the staff workspace reads the new tables.

## Pieces

- `domain.ts`: question shapes and limits, refused wording (birth date or age, medical, allergy, medicine, diet,
  insurance, social security, ID or card numbers), the fill-in definition, link state and totals. Pure.
- `repository.ts`: the director's side. Every function checks the viewer again.
- `public.ts`: the parent's side, by private token only. A link that can't be used (unknown, expired, used, revoked,
  draft or closed form) gets one answer.
- `link-email.ts`: the `CLUB_MADE_FORM_LINK` email. The body holds a sentinel; the token is minted at delivery and only
  its SHA-256 is stored. A definitive delivery failure retires the link.

Send limits share the outing-slip buckets on purpose: one set of rules for every email a club sends to families by private link.

Audit rows hold counts and ids only, never a question, an answer or an address. The send uses the same rate limits as
outing permission slips.

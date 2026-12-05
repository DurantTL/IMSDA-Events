# Club-made forms (#2098)

A club's director builds a form of the club's own (a camp-out sign-up, shirt sizes, a survey), sends it to chosen
families by private link and reads the answers and totals.

## Who can read answers

Only a real director or deputy of the club that owns the form, signed in with their own account.

- Not another club's director or deputy (the form is "not found").
- Not an Area Coordinator, conference staff or a system administrator.
- Not staff acting as the director. Every function here refuses a viewer whose actor is `STAFF_ACTING`, for reading,
  building and sending alike (`access.ts`, `madeFormsLeaderOnly`).

Part 2 (#2099) adds a way for a club to grant help access. Until then nobody outside the club can open an answer.

## Who a form is sent to

Chosen from this year's active roster. A youth or underage member's link goes to the first parent or guardian with a valid
email, else the first emergency contact with one. An adult (staff, volunteer, any other type) gets it at their own email:
the roster contact email, else the email on their person record, the same two places club messages read. A member with no
email on file is listed as "No email on file" and skipped. The parent page says "For: <name>" for either. A link stops
working if the member is no longer active on the roster.

## Part 2 (#2099)

- **Copy** (`copy.ts`): the club's director or deputy copies any of the club's own forms (any status or year) into a new
  draft named "Copy of <name>", with the same note and questions, this club year, and no links, replies or alert
  addresses. It is re-checked with `parseMadeFormInput`; a stored form that no longer passes is refused in plain words.
- **Samples** (`samples.ts`, table `ClubMadeFormSample`): system administrators add, edit, hide or show and delete sample
  forms on `/admin/club-forms/made-form-samples`. A director's New form page offers "Start from a sample" for the active
  ones. Starting makes the club's own draft (same code path as Copy); later edits to a sample never change it. Three
  starter samples come from the migration, and `tests/club-made-form-samples-2099.test.ts` parses their text through the
  form rules so the SQL can't drift.
- **Reply email** (`reply-alert.ts`): up to ten addresses per form (`replyAlertEmails`), saved on their own at any status.
  When a family answers, one email per address is queued after the reply commits and never throws. It says only that
  someone answered "<form>" for "<club>", with a sign-in link to the answers page: no answers, questions, names or
  family emails (the #1017 pattern). Audit rows hold a count, never an address.
- **Past years** (`past-years.ts`): once the club has started the new year (#1323), forms from earlier club years are
  listed under a collapsed Past years part of the Club-made forms section. Nothing is closed or deleted; a draft is
  always current. "Start the new year" also shows when only club-made forms are from earlier years.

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

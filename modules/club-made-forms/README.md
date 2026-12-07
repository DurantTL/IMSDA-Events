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

## Fees (#2100)

A form may carry an optional fee, set by the director while the form is a draft and locked with the questions once it is sent.
`ClubMadeForm.fee` is null (no fee: the form behaves exactly as before) or `{ fixedCents, choices: [{ question, option, cents }],
payerPaysCardFee }`: one fixed amount and or a price per choice of a pick question (camp-out $25, shirt $12). `madeFormFeeSchema`
and `checkMadeFormFee` (`domain.ts`) refuse a price on a choice the form does not offer, a price under $1.00, and a form whose
dearest possible total is over a club charge's limit. Sample forms (#2099) carry no fee; copying a form copies its fee.

- **The server owns the amount.** `madeFormFeeCents` works the total out from the answers the server stored (after
  `sanitizeClubFormAnswers`, so only the form's own keys count). The fill-in page uses the same function only to show a
  running total; the browser never sends an amount. The result is kept on the reply as `feeCents`.
- **Card option.** Only while the club has an approved connection with an account and location (#2093), the Card payments
  feature on and the provider configured (`clubCardPaymentAvailable` in `modules/club-payments/form-charge.ts`, the same
  `payAvailability` test the pay page uses). Asked on the page and again, inside the transaction, when the answers are sent.
  Otherwise the family sees the cost and the director keeps using the Paid tick.
- **The charge.** On submit, with a fee the card can take ($1.00 up to a club charge's limit) and card available, one
  `ClubCharge` (`sourceKind FORM_REPLY`, `formReplyId` unique, the club's own `organizationId`, the form's card-fee choice) is
  made in the same transaction as the reply. The response carries the family's private `/pay/club/<token>` path, shown once;
  only its hash is stored. The family then pays at the #2094 checkout, to the club's connected account, and the signed webhook
  counts the payment on the charge. Nothing in this module marks money received. A family who leaves before paying has an open
  charge the director can see under the club's Charges (new link, email the link or cancel).
- **Reading it back.** `loadMadeFormTracking` finds a reply's charge by the reply AND the club, so a charge of another club can
  never mark this club's reply paid. A reply reads Paid by card (partly refunded, refunded: from #2095's refund totals), Paid by
  hand (the director's tick) or Unpaid. A reply paid by card has no tick. Ticking Paid by hand on a reply whose charge is still
  open cancels that charge so the family can't pay twice (refused while a card payment is being confirmed).
- **Refunds** are the #2095 path (the club's own payment dashboard and its signed webhook). There is no refund control here.
- `modules/club-payments/form-charge.ts` never reads a club-made form table (the isolation test keeps that true).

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

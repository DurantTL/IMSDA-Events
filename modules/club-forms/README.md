# Club forms module (#610)

Forms that belong to no event. A club fills one in for a member, or emails a
single-use, expiring private link so a parent or staff person fills it in
themselves. Every form is off until a system administrator turns it on.

## What lives here

- `definitions.ts`: the eleven seeded templates (Pathfinder Club Membership
  Application, Staff/Volunteer Service Information Form, Off-Premises Permission
  Slip, Transportation Passenger List, then, from #1221: TLT Application, Pathfinder
  of the Year and TLT of the Year nominations (reused from the event templates of
  #606, keys `club_tlt_application`, `club_pathfinder_of_the_year`,
  `club_tlt_of_the_year`), TLT Program Recommendation, Can Collecting Report, and
  Pathfinder Club Photo and Video Release). All are created off. Definitions use the registration-form
  definition schema (`modules/forms/definition.ts`) and its validator
  unchanged. Text a field label cannot carry (Pledge and Law, approval and
  waiver wording, instructions) is `sectionNotes`. Each template also names its
  sensitive fields, its birth-date fields (a subset), and any staff-only
  (office use) fields.
- `domain.ts`: pure rules: answer sanitizing and validation, the plain and
  sensitive split, link state, email delivery status, and the viewer/role matrix.
- `templates.ts`: sync of the seeds, the on/off switch, what clubs may list.
- `reseal.ts`: the re-seal step a template version bump runs (see below).
- `submissions.ts`: fill in for a member, list, and open one submission (the
  audited read).
- `links.ts`, `link-email.ts`: private links and their email.
- `outing-domain.ts`, `outing-fill.ts`, `outings.ts`: outing permission slips (#1672, below).
- `access.ts`: turns a session into a viewer (club leader, Area Coordinator,
  conference staff).
- `csv.ts`: the staff CSV. Sensitive columns are absent; plain answers, including the emergency and physician/clinic ones, are in it.
- `plain-emergency.ts`, `unseal-emergency.ts`: the 2026-11-07 decision (fixed key list) and the human-run script that moves existing answers out of the sealed value.

## File uploads (#2361)

A form can ask for files with a **File upload** question in the builder. There is no separate switch: it is on once the
form is published with it. Non-health documents only. The question is always optional and never has a show-when rule.

- **Never:** the outing permission slip, open applications, the passenger list layout, or club-made forms (their builder
  has no such type). Outing slips and open applications also drop file questions when filled, so a form whose "Who fills
  it in" is changed later takes none.
- **Health:** a question that is marked sensitive, or whose key, label, help text, section title, section description,
  section notes, form name, form
  description or any information block reads as health-related (`modules/form-uploads/policy.ts`), is refused at publish and
  checked again when filling. There is no purpose setting, so no health purpose can be chosen.
- **Adding:** the club's director or deputy, or a system administrator acting as the director, while filling in; or the
  private-link filler before submitting. Files are sent in the same request as the form (`file-request.ts`), so a
  refused save or submit keeps nothing. PDF, PNG, JPEG or WebP read from the bytes, 10 MB each, 3 a question, 30 MB in
  one save or submit, 100 MB for a club in all, through the form uploads' scanner hook (none is connected). Rate limited.
  A private link receives one upload at a time and each server process a few in all (`upload-slots.ts`); the next one
  is asked to try again (503 with `Retry-After`).
- **Seeing:** only the club's director and deputies and system administrators see the names and can download, through a
  link that lasts one minute (`files.ts`). Everyone else, including Area Coordinators, Event Admins, Clubs
  Administrators (also when acting as director) and the TLT director, sees "Restricted". Link fillers can't download.
  Listing, links, refusals, downloads, additions and deletions are audited with ids only. Files are not in the CSV,
  logs or email.
- **Deleted:** after the club year of the form (or the year the file was added, if later), by the outbox sweep; when the
  form is deleted (also by an approved deletion request); and when the people the form is about are anonymized (a file is kept while anyone
  it is about has not been; if the form now names someone else, the anonymized person's id comes off the file). A club with
  filled forms can't be deleted. A row outlives its form until its stored file is deleted, so a failed delete is retried.
- **People and holds:** each file keeps the ids of the people its form is about (the member it was filled in for or added
  to the roster as), so they are still known after a roster removal or transfer. While one of them is under an active
  legal hold, the file can't be removed from a draft, the form can't be deleted and no sweep deletes it, whether or not
  the form has sensitive answers.
- Stored under `ASSET_STORAGE_DIR/club-form-uploads/<club id>/` (table `ClubFormUpload`). Check: `npm run test:club-form-uploads`.

## Forms for one kind of club

A seed's `onlyClubKind` (today `adventurer_membership_application` and its Spanish twin
`adventurer_membership_application_es`, both `ADVENTURER`) limits a form to clubs of that
`Organization.clubKind`, on or off. It is read from the code by template key, never stored: clubs of the other kind
don't see it in their lists (director or Area Coordinator), can't fill, save, send or use a link for it, and don't owe
it when it is required. It can't be an open application (so it is on no public page) and the builder can't copy it.
Past submissions of a club whose kind is later changed stay readable.

## Who sees what

| Viewer | Fill in / send link | Submitted forms | Health and conduct answers (sealed) | Birth dates |
| --- | --- | --- | --- | --- |
| Director or deputy (or a system administrator acting as the director) of the club | yes | own club, including drafts | shown | shown |
| Registrar, reporter | no | no | no | no |
| Another club's director | no | no (not found) | no | no |
| Area Coordinator (or admin acting as one) | send a link for any club (#1221; narrow in `viewerCanSendLinkForClub` once #843 assigns areas), not fill in | every club, submitted only | `Restricted` | `Restricted` |
| Event Admin of a current event | no | every club, submitted only | shown | `Restricted` |
| System administrator | no (unless acting as a director) | every club, submitted only | shown | shown |

**Emergency contact and physician/clinic answers are not in that column.** On
the Off-Premises Permission Slip (`physician_name`, `physician_phone`,
`clinic_name`, `clinic_phone`, `emergency_contact_phone`) and the Transportation
Passenger List (`passenger_N_emergency_contact`) they are plain answers, by
Caleb's decision of 2026-11-07 (ADR 0005 Addendum G): directors carry the paper
forms, and the system copy is a backup that must stay reachable in an emergency.
Everyone who can see one of those submissions sees them, Area Coordinators
included, and they are in the CSV. The code that allows this is
`plain-emergency.ts`; every other field that would stop being sensitive is still
refused.

**Conference staff** is only system administrators and users with an ACTIVE
`EVENT_ADMIN` membership on an event that has not ended (`hasEventEnded`; the
event model has no archived state). No other event role gets in, whatever other
permissions it holds, including `VIEW_SENSITIVE_DATA`. Every path uses the one
gate in `access.ts` (`resolveStaffViewer`): the staff list and pages, the CSV
export, and the More card.

**Birth dates** follow ADR 0005 Addendum A: only the club's own director and
deputies and system administrators read full birth dates. A template marks them
in `birthDateFieldKeys`; they are also in `sensitiveFieldKeys` (so they are
sealed) and everyone else sees `Restricted`.

The coordinator health view (#658, ADR 0005 Addendum C, Proposed) is a separate,
narrow read-only view over some of these answers and the club registration's
dietary note. It does not change this table: Area Coordinators still see
`Restricted` here.

Club pages sit behind the roster's second step (these files hold birth dates
and health answers).

**A form that is switched off** blocks new fills and new links only. The
club's past submissions, and the Area Coordinator and staff views of them, stay
readable (read-only). A private link to a switched-off form stops working.

## Add to roster (#721)

A template can allow its submitted forms to be added to the club roster. It is
a per-form setting in the builder ("Allow adding to the roster"), stored as
`ClubFormTemplate.rosterMapping` (field keys only, never an answer) and edited
with the rest of the draft, so it is published and versioned with the form.
`roster-mapping.ts` holds the shape and every rule; `roster-add.ts` the two
steps.

- **Mapping:** the admin picks the roster type (youth member or staff) and which
  question fills each roster field (name, birth date, gender, class, role, up to
  two emergency contacts, for youth and staff alike). The seeded Membership Application and Staff/Volunteer
  templates ship with a mapping pre-filled from their field keys, **off**; it
  applies until the template has its own stored mapping.
- **Protection rules** (checked in the builder, at publish, and again before the
  action is offered or used): the roster's birth date comes only from a field the
  template marks as a birth date and stays sealed; a birth-date field can fill
  nothing else; any other sensitive field can fill nothing; a health field can
  never be mapped (sensitive health answers are blocked by the rule above, and a
  health-looking question that nobody flagged is blocked by wording). The
  encrypted Health Record (#611) is never read or written from a form.
- **Who:** the club's director and deputy (or an admin acting as the director),
  for their own club. Registrars, Area Coordinators and conference staff never
  see the action.
- **Flow:** on a submitted form, **Add to roster** opens a review screen,
  pre-filled from the mapped answers (the open is audited like any open of a
  form with sensitive answers). Nothing is written until the director confirms.
  The director checks and edits the details, and the roster's own validation
  applies. It is always the current club year (only it is editable, #541). A
  form already filed against a member can only be linked to them, never add a
  new person. A member later removed from the roster counts as not added, so the
  form can be added again.
- **Duplicates:** the same name and birth date in the club and year offers
  **Link to existing member** instead. People are never merged; linking only
  records which member the form belongs to and changes nothing on the member.
- **Record:** the submission stores `rosterAction` (`ADDED` or `LINKED`),
  `rosterActionMemberId` and `rosterActionAt`, and also files itself against the
  member (`rosterMemberId`), so the form shows in the member's own list of forms;
  its answers never change. The applicant's address stays on the form. The
  action then reads "Added to roster" and links to the member. Add and link are
  audited (`CLUB_FORM_SUBMISSION_ADDED_TO_ROSTER`,
  `CLUB_FORM_SUBMISSION_LINKED_TO_ROSTER`) with ids and the template key only.
- **Birth date:** only the applicant's own birth-date question can fill the
  roster's birth date: the first birth-date question in form order that is not
  about a child or relative (the Staff form has five children's birth dates).
- **Gender:** both seeded forms (version 3) ask a required Male/Female question
  that maps to the roster's gender. Older submissions without it still work; the
  director picks it on the review screen.
- **Grade, school type and church membership (#1664, #1668):** the Membership
  Application (version 4) maps its required Grade (5th to 12th) to the roster's
  grade, and two new optional questions, School type and "Is the Pathfinder a
  member of the Seventh-day Adventist church?", to the roster's school type and
  church membership. They are pre-filled on the review screen for the director
  to check; "Link to existing member" copies nothing. A copy of the form edited in
  the app keeps its own questions and mapping until an administrator adds them.
  A staff mapping cannot name these three fields.
- **Not mapped:** the roster has no address or member-contact field, so the
  applicant's address and own phone or email are not copied. The Membership
  Application's phone pre-fills the first guardian's phone.

## Youth director contact box (#1685)

The membership application (v5) has an optional checkbox, `youth_director_contact`, that starts checked (the field's
`defaultChecked`; only a checkbox can carry it, and it only sets a new, untouched form a family opens: a private link or
the public form. A director typing a paper form in the club screen starts it unchecked, so nothing is agreed for a
family). When the director adds the form to the roster, or links it to an existing youth member, the roster copies that one key by name (`DIRECT_CONTACT_FIELD_KEY`), whatever the form's stored mapping
says, and reads it from the saved answers on the server, never from the review screen: checked is `AGREED`, unchecked is
`DECLINED`, no answer (older forms, a copy edited in the app) is "Not asked". It is stored on the roster member with who
and when, carries to next year and a transfer, and the family can remove or allow it later from their Profile. It only
controls direct contact by the conference youth director; the Youth directory lists every youth either way. The wording
is a draft until Caleb approves it.

## Sensitive answers

- Marked per field in the template (`sensitiveFieldKeys`).
- Split from the plain answers before anything reaches Prisma, and sealed with
  `lib/secret-box.ts` (AES-256-GCM). The key purpose includes the submission id,
  so a sealed value cannot be opened on another row.
- Never in: the plain `answers` column, list queries, the CSV, logs, audit rows,
  the outbox, or `PublicRegistrationSubmission` drafts (club forms have their
  own tables and never touch the public-form draft path).
- Every open of a submission that has sensitive answers writes a
  `CLUB_FORM_SUBMISSION_VIEWED` audit row first (who, which submission, club,
  form, purpose, and whether the answers and birth dates were revealed; never an
  answer). If the audit write fails, nothing is returned. The club in the page's
  URL is checked before the row is written.

### Changing which fields are sensitive

`sensitiveFieldKeys` decides what is sealed *at write time*. A template version
that makes a field **newly sensitive** would leave that answer in the plain
`answers` column of every existing submission, so `syncClubFormTemplates`
never applies such a change by itself: it runs `resealClubFormSubmissions` in the
same transaction as the template update, moving the answer into each
submission's sealed value. It needs `SECRET_ENCRYPTION_KEY`, and it fails (and
changes nothing) if it cannot re-seal. A version that would make a sensitive
field **stop** being sensitive is refused outright; that needs a reviewed,
hand-written change; so is a birth-date field that stops being one. The one
reviewed change so far is Caleb's of 2026-11-07: the emergency contact and
physician/clinic keys of the Off-Premises Permission Slip and the Transportation
Passenger List (`plain-emergency.ts`, a fixed list, not a setting). The sync
applies it to the template (and to a copy edited in the app that kept the key);
existing answers are then moved out of each sealed value by the human-run
`npm run club-forms:unseal-emergency` (dry run by default; idempotent; audit rows
hold counts and the acting user's id only).

**Runbook, after the deploy that carries this change:**

1. `npm run club-forms:sync` (the deploy entrypoint already runs it).
2. `npm run club-forms:unseal-emergency` (dry run: takes no lock, changes
   nothing, prints counts and any `NOT_SYNCED` / `FAILED` template).
3. `npm run club-forms:unseal-emergency -- --execute --actor <your account email>`
   (the actor is required and is recorded on the audit row).
4. Run step 3 again to confirm it moves 0.

Until step 3 has run, an old submission's emergency answers are still inside its
sealed value: viewers who may open sealed answers see them, and everyone else
sees `Restricted` for them rather than a blank. The builder does not offer to
make these keys sensitive again, and a draft or a copy edited in the app that
still lists them has them removed (the sync does it for stored drafts; save and
publish do it too). Changing only
the birth-date class needs no re-seal, since both classes are sealed.

The re-seal runs in the **sync step**, `npm run club-forms:sync`, which
`docker-entrypoint.sh` runs after `prisma migrate deploy` and before the app
starts (run it by hand locally after `db:seed`). A system administrator can also
run the same `syncClubFormTemplates` from **Sync templates** on `/admin/club-forms`
(`POST /api/admin/club-forms/sync`, #742): it shows UPDATED / SKIPPED / unchanged
per form, and its audit entry (`CLUB_FORM_TEMPLATES_SYNCED`) holds counts only. It carries on past a form it refuses, reports every refusal
and exits non-zero. Until it has run for a version bump, writers refuse the
behind form ("temporarily unavailable"), the admin page shows "Needs sync", and
readers and the CSV restrict the union of the stored and the code's sensitive
keys. Writers also take a share lock on the template row with a 3 s
`lock_timeout` and answer "being updated" (`FORM_BUSY`) rather than wait behind
a re-seal.

## Club form builder (#712)

System administrators edit every form and create new ones at
`/admin/club-forms` (builder at `/admin/club-forms/<key>`; desktop only, phones
get `BuilderPhoneNotice`). Every route (`app/api/admin/club-forms/**`) runs the
cross-origin check and `requireSystemAdministrator` on each request.

- **Draft and publish.** A save stores the whole next-version spec in
  `ClubFormTemplate.draft` (the live columns do not change). Publish, in one
  transaction under the template's row lock, writes the draft to the live
  columns, bumps `version` by one and records the version in
  `ClubFormTemplateVersion` (frozen copies, add-only; the migration backfills
  each template's current version). `builder.ts` is the server side,
  `builder-domain.ts` the pure rules.
- **Validation** reuses `registrationFormDefinitionSchema` (unique keys, valid
  choices, ranked-choice min and max) plus club form limits (no pricing,
  capacity, calculated fields, attendee roster or payment) and returns issues
  keyed `field:<id>`, `section:<id>`, `removed:<key>` or `template`. Saves and
  publishes both check; a stale tab (`baseVersion`, `expectedDraftUpdatedAt`)
  is refused with `TEMPLATE_CHANGED`.
- **Old submissions** show and export on the version they were filled in on
  (`getClubFormTemplateAtVersion`, `versions.ts`). Sensitive and birth-date keys
  are the union of that version's and the current ones, so an older view can only
  be more restricted. The CSV has a column for every non-sensitive field any
  version had. A draft submission being edited moves to the latest version.
- **Sensitive-flag protection.** A field that was sensitive or a birth date in
  any published version keeps that flag (refused on save and publish) and cannot
  be deleted while any submission exists; it is hidden from new forms instead
  (`hiddenFieldKeys`: kept in the definition, left out of new fills, links and
  validation). Marking a field sensitive later re-seals existing answers in the
  publish transaction (`resealClubFormSubmissions`; fails, changing nothing, if
  encryption is not set up). The builder reads definitions only: no answer, sealed
  or plain, reaches it, its logs or its audit rows.
- **Sync.** Creating a form or its first publish sets `customizedAt`; the sync then
  skips it (logs it, prints `SKIPPED`) and it no longer follows the code's seed
  version, though a key the code seed later marks sensitive is still sealed in
  existing answers. An unpublished draft does **not** pause the sync: a seed
  version bump is still applied to the live columns (with the usual re-seal), so
  the live form stays fillable. The draft stays in place but goes **stale**
  (`draftBaseVersion` no longer matches `version`): the sync logs and prints
  `UPDATED <key>: draft is now stale` and still exits 0; save and publish refuse a
  stale draft (`TEMPLATE_CHANGED`, "The form was updated by a code change after
  this draft was started..."); the builder shows a notice and Discard. Discard is
  available whenever a draft exists. Never-edited seeds update from code as
  before. A seed that is behind the code cannot be edited until the sync has run.
- **Unfinished drafts.** A save accepts any draft that is structurally a draft
  (size-capped) and returns the full check's problems as warnings; publish runs
  the full check and the protection rules under the lock. A stored draft that no
  longer parses is shown with an error and a Discard button.
- **Hidden fields** are left out of every new-fill path (director page, draft
  edit, private link) and the server ignores answers to them. A draft saved again
  carries forward stored plain and sealed answers to hidden or removed fields
  (never returned to the client; anything that came out of the sealed value goes
  back into it, and an unreadable sealed value answers `SENSITIVE_UNREADABLE`). Views and prints omit a hidden field with no
  answer; the CSV formats each row with its own version's field and keeps
  headings unique.
- **Audit.** `CLUB_FORM_TEMPLATE_CREATED`, `_DRAFT_SAVED`, `_DRAFT_DISCARDED`,
  `_PUBLISHED`, `_ENABLED` and `_DISABLED` carry the actor, template key and
  version.
- A copy starts from the published version (not the draft), drops hidden fields,
  and starts as a disabled version 1.

## Private links

- One address, typed by the director, or by an Area Coordinator for any club (#1221,
  `POST /api/attendee/area-clubs/[organizationId]/forms/links`: same rate limit, expiry
  and outbox; no roster member). `ClubFormLink.createdAs` records `CLUB_LEADER` or
  `AREA_COORDINATOR` (null before #1221) and the submission page shows who sent it.
  The email is queued in the link's own
  transaction and delivered after it commits (`after()` in the route; the
  outbox sweep retries).
- The email body holds a sentinel. The token is minted when the message is
  delivered (`prepareClubFormLinkBodyForDelivery`), only its SHA-256 is stored.
- If the email finally fails the link is withdrawn: a non-retryable error or
  running out of retries or a stale claim on the last attempt (`email-delivery.ts`),
  or a bounce, failure or suppression from the provider that actually applied
  (`resend-webhook-repository.ts`; a spam complaint arrives after delivery and
  does not withdraw the link), all through
  `retireClubFormLinkForMessage`. The director's list shows the email's delivery
  status (sending, sent, delivered, not delivered).
- Single use: the submit path spends the link with a guarded `updateMany`
  inside the transaction that creates the submission, so racing submits produce
  exactly one submission.
- Default 14 days (1 to 30). Every unusable link gets the same 404.
- Rate limits: `checkClubFormLinkRateLimit` (read, submit) per client, token and
  pair; `checkClubFormLinkCreateRateLimit` per director, club, client and
  recipient.
- The token segment of `/club-forms/` and `/manage/` paths is redacted from the
  request context that log lines carry (`redactTokenPath`).

## Deleting a club

`getOrganizationDeletionCheck` counts filled club forms and private links as
blockers (deactivate the club instead); the foreign keys are `Restrict` as well.

## Open items for a human

- Wording the issue summarises rather than quotes (the membership application's
  statement, waiver and five cooperation points; the Pledge and Law) is drafted
  from those summaries and must be compared with the conference's official forms
  before the template is enabled.
- If #150 (signature evidence) ships, replace the typed name plus acknowledgment
  with it.

## Public Club forms list (#1221)

`/clubs/forms` (`public-index-domain.ts`, `public-index.ts`) lists the forms in three
groups with one line on who fills each in. Director items link to
`/account/clubs/choose?to=<key>`, a signed-in chooser whose `to` must be a key in the
fixed `clubChooseTargets` allowlist (never a path). Items sent by private link only
say so; an item whose club form template is off says "Not available yet." with no
link. The page reads each template's key and `enabled` flag only.

## Who fills it in, and open applications (#1229)

- `ClubFormTemplate.fillMode` is `FAMILY` (a parent, member or recommender through a private link), `CLUB` (the
  director fills it in) or `OPEN_APPLICATION` (anyone, through one public link). The code seed carries the default;
  `effectiveClubFormFillMode(stored, key)` is stored, then seed, then `FAMILY`. `club-forms:sync` writes the seed's
  value only while `fillModeChangedAt` is null (also for templates edited in the app) and never over a system
  administrator's choice (Admin, Club forms, "Who fills it in", audited).
- The director's Forms page groups enabled forms by it (`groupClubFormsByFillMode`); an open application sits under
  club forms with "Copy application link".
- An open application is `/clubs/forms/apply/<templateKey>` and `/api/public/club-form-applications/<templateKey>`
  (`open-applications.ts`, rules in `open-applications-domain.ts`). It reuses the private link's answer rules
  (`public-fill.ts`). The applicant picks an active club (id and name only) or "Not listed" with a typed name; a
  submission is `enteredVia: OPEN_APPLICATION`, with an idempotency key (the same key returns the first result).
  Off says "Not available yet."; staff can close the link per club year (`ClubFormOpenLinkYear`).
- A "Not listed" submission has a null `organizationId`: only conference staff can list or open it, and it can't be
  added to a roster. Every permission rule in `domain.ts` takes `string | null` so null never matches a club viewer.

## Outing permission slips (#1672)

A club's director or deputy sets up the conference's Off-Premises Permission Slip
(`off_premises_permission_slip`) for **one outing**, sends it to the families going and
sees who has signed. Pages: the Forms tab section "Outing permission slips", `/forms/outings/new`
(also `?copy=<outing>`: details and questions come across, dates are left empty),
`/forms/outings/<id>` (details, send, who has signed, resend, close, copy) and
`/forms/outings/<id>/print`. API: `app/api/attendee/clubs/[organizationId]/forms/outings/**`
(create, `send` (also resend), `close`), each behind the cross-origin check and
`requireClubLeaderViewer`.

- **Storage.** `ClubFormOuting` (club, template, club year, `details`, `questions`, OPEN or CLOSED)
  and `ClubFormLink.outingId`. An outing holds no answer and no personal data. The slip template is
  not changed: no version bump, no re-seal. If a system administrator has not turned the slip on,
  the director sees a plain message (`SLIP_TEMPLATE_OFF`) and cannot create an outing.
- **Locked sections.** The child and family, permission statement, medical and emergency and
  signature sections are the template's own and are never altered. On an outing link the permission
  section keeps its title and wording but its three typed fields (`activity`, `activity_date`,
  `ride_with`) are replaced by the outing's details, shown read-only under the template's own labels for those three fields (read from the definition, never hard-coded); the server sets those three
  answers from the outing (`prepareOutingAnswers`) and ignores anything the parent sends for them,
  then validates the whole slip, so every required section stays required. The date answer is the
  first date; times, cost, what to bring and the note are shown, not stored as answers.
- **Club questions.** Up to 5, each short text, yes/no or a choice (2 to 8 choices), optionally
  required, asked in their own section after the permission section (`outing_q_1` ...). They are never
  sensitive. A question is refused (create fails with `question:N`) when its wording or any choice reads
  as a birth date or age, or as medical, health, dietary or insurance (the #408 `looksLikeMedicalFreeText`
  words plus more, for every type, `outingQuestionProblem`). Medical and emergency answers keep
  today's handling (ADR 0005 Addendum G); the club cannot add a sensitive field.
- **Sending.** The director picks youth members (YOUTH, UNDERAGE) of this club's current year. Each
  gets one link by the existing `createClubFormLink` flow (one email, one recipient: the member's first
  parent or guardian (#2058) with a valid email on the roster, else the first emergency contact with one), so tokens, expiry (1 to 30 days), outbox delivery, withdrawal on
  failure and the per-recipient rate limit are unchanged. Members with no parent or emergency contact email, who already signed
  or already have a live link are skipped and reported by name, never by address. Resend withdraws
  a still-open link and sends a new one; a signed member is never resent. At most 100 members per send. A resend (and any send) locks the member's roster row and withdraws that member's open links in the same transaction that makes the new one, so a double click leaves one live link. Rate limits are an outing's own (`checkClubFormOutingSendRateLimit`: 40 send actions an hour per director, 100 a day per club; `checkClubFormOutingRecipientRateLimit`: a family (one address) is charged once per send however many children share it, 3 sends an hour per address per outing and 12 an hour per address in all, then, only if the address passed, the club's 400 slips a day, one per child), not the one-at-a-time limits of a typed link; the director is told which limit was hit.
- **Tracking.** Each member shows Signed, Not yet or Link expired (a withdrawn or undelivered link counts
  as expired), with the email delivery status and a link to the signed slip. The page and print view hold
  no answers and no email addresses. Closing an outing withdraws every open link; signed slips stay.
- **Who sees what.** Creating, sending, tracking, copying and closing are the club's director and
  deputy (or an administrator acting as the director) only: Area Coordinators, conference staff and other clubs are refused
  (another club's outing id is "not found"). A signed slip is an ordinary submission, so the table above applies unchanged
  (Area Coordinators: submitted only, sealed answers `Restricted`); the club's questions and answers show in
  its own section (`withOutingQuestions`). Outing links are not listed under "Private links you sent".
- **Not included:** the club's questions are not columns in the staff CSV (it follows the template).

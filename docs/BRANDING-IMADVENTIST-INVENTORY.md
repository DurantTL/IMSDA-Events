# IMAdventist branding inventory (#1549)

The product name is **IMAdventist** and the logo is the approved symbol `public/brand/imadventist-symbol.png`.
Since #2026 the names, descriptor, region line, help addresses and logo are read from Platform settings through
`loadBranding()` (`modules/system-admin/branding.ts`; rules in `branding-domain.ts`); `lib/brand.ts` holds only the file
paths of the product's own symbol (the default when no logo is stored) and the older name constants that the email code
still uses until part 4 of #2026 lands. `components/brand-link.tsx` draws the stored logo, or the symbol when none is set; the old capital-I mark
(`BrandMark`, `.brand-mark`, `.brand-flame`, the yellow tile and purple dot) is removed.

## Changed

| Area | Files | What changed |
| --- | --- | --- |
| Logo | `components/brand-link.tsx`, `components/brand-link.module.css`, `components/brand-mark.tsx` (deleted), `app/globals.css` | Symbol is the default everywhere (42px, readable collapsed and on mobile). Link destination `/calendar`, guarded navigation, 44px target and focus ring are unchanged. The `publicBrand` and `compact` props are gone. |
| Chrome | `components/app-shell.tsx`, `components/club-portal-masthead-view.tsx`, `components/coordinator-masthead-view.tsx`, `components/workspace-shell.tsx`, loading pages under `app/(public)/{events,register,manage}` | IMAdventist wordmark and label ("IMAdventist Club portal", "IMAdventist Club coordination"), loading fallback text, loading-page symbol. |
| Metadata | `app/layout.tsx`, `app/page.tsx` | Title default and template, `applicationName`, icons. The home page title is now `absolute` so it does not get a second "\| IMAdventist". |
| Page copy | sign-in, account, unsubscribe, authenticator help, settings, people, communications, payments and club screens in `app/` and `components/` | "IMSDA Events" product wording became "IMAdventist". |
| Email defaults | `modules/communications/email-layout.ts`, `email-layout-domain.ts`, `transactional-messages.ts`, `effective-delivery.ts`, `messaging-repository.ts`, `lib/env.ts` (`ACCOUNT_EMAIL_SENDER_NAME` default), staff-invitation, general-link, honors, lodging and club-teams fallbacks | Header and footer names, "why you got this" lines, signatures, subjects, code-defined default sender display names. The header mark is now the symbol image, served from the site's own `/calendar` address; without that address only the name shows. Signature stripping still recognises the old "IMSDA Events" closing line. |
| Other modules | `modules/*/email.ts` and `*-email.ts`, `club-imports/invites.ts`, `organizations/*`, `calendar/deadlines.ts`, `security/security-check-code-email.ts`, `health-records/link-email.ts`, payments and reporting messages | Product name in app-written text. |
| Print and PDF | `modules/reporting/club-packet-repository.ts` (`CONFERENCE_NAME` packet header), `modules/invoices/invoice-pdf.ts` and `modules/registration-pdf/render.ts` (PDF metadata), `app/(workspace)/more/reports/packets/page.tsx` | App-generated headers and metadata. Sample PDFs in `docs/samples/` were regenerated from synthetic data. |
| Tests and scripts | `tests/**`, `scripts/**` (`.ts`), email snapshots | Updated to the new strings; new `tests/brand-imadventist-1549.test.ts`. |
| Rules doc | `docs/SITE-RULES.md` (A7) | Wording now says IMAdventist symbol. |

## Retained, with reason

| Where | Value | Reason |
| --- | --- | --- |
| `modules/access/mfa-service.ts`, `modules/attendee-accounts/mfa-service.ts` | `"IMSDA Events"` authenticator issuer fallback | Authenticator issuer needs a separate explicit review. Changing it would show a different name for new enrolments only and can confuse existing authenticator entries. The normal issuer is the host name. |
| `modules/access/passkeys.ts`, `modules/attendee-accounts/passkeys.ts` | `rpName: "IMSDA Events"` | Passkey relying-party configuration needs a separate explicit review. |
| `tests/passkey-domain.test.ts` | `organizationName` sample | Matches the retained platform-settings default below. |
| `prisma/schema.prisma` defaults and `prisma/migrations/**` | `'IMSDA Events'` column defaults (`organizationName`, `defaultSenderName`, `emailHeaderName`, `emailClubHeaderName`) and the schema comment | Changed in #2026 (migration `20270199500000_branding_settings`): the four defaults are now the neutral "Events", and existing rows keep their saved values. The seed sets the synthetic site's values explicitly. Older migration folders still carry the old default text. |
| `modules/communications/email-layout.ts` | Legacy "IMSDA Events" closing line | Kept so already-stored message bodies still lose the old signature. |
| Conference references (IMSDA, Iowa-Missouri Conference, `support@imsda.org`, `imsda.org`) | n/a | These name the organization, not the product. |
| Technical identifiers | Cookie names, env var names, `APP_BASE_URL`, routes, database models, `IMSDA_*` constants, CSS class names | Not display branding. |
| Email sending addresses and domains | `ACCOUNT_EMAIL_SENDER_ADDRESS`, provider identities, domains | Need separate explicit review if ever changed. Only display names changed. |
| `modules/*/README.md` (communications, payments, organizations) | prose | Developer docs. Update when those READMEs are next edited. |
| `scripts/install-xcloud-runtime-guard.sh` | systemd unit descriptions | Operations tooling, not user-facing. |
| `docs/platform-documentation/**`, `docs/ui-audit-*`, `docs/BUILD-STATUS-*` | historical or generated documents | Historical evidence and exports. A refresh of the briefing exports is a separate task. The design system (`docs/design-system/`) was refreshed for IMAdventist on November 6, 2026: the `BrandMark` page became `Logo`. |
| Event-specific content | event names, custom sender names, custom logos, authored templates | Authored content is never rewritten. |

## Saved settings and templates that need a separate, human-reviewed update

None of these were changed by this work. Each is a live data change.

1. **Platform settings row** (`PlatformSettings`): `organizationName`, `defaultSenderName`, `emailHeaderName` and
   `emailClubHeaderName` hold `IMSDA Events` unless an administrator changed them. New code defaults say IMAdventist, but
   an existing row keeps its saved value, so sent emails and the preview still show the old header name until an
   administrator edits Platform settings (or a reviewed data update is run). Fresh databases also get the old value
   from the schema default.
2. **Central email settings** (`defaultSenderName`) and **per-event email settings** (`senderName`): saved sender display
   names stay as they are.
3. **Stored message templates, announcements and the outbox** (`senderNameSnapshot`, saved bodies and subjects): historical
   records are not rewritten.
4. **Authenticator and passkey enrolments** already created under the old names.
5. **Provider-side names** (Square application and item names, Cloudflare Turnstile widget name, Google OAuth consent
   screen): configured outside this repository.

## Emails and fallbacks read Platform settings (#2026, part 3)

Every value below comes from `loadBranding()` (`modules/system-admin/branding.ts`) and the email header and footer
fields already in Platform settings. A blank optional value hides its line or falls back to the organization name, and
no code fallback names an organization. The seeded site (`prisma/seed.ts`) holds the IMSDA values.

| Where | What changed |
| --- | --- |
| `modules/communications/email-layout-domain.ts`, `email-layout-settings.ts`, `email-layout.ts`, `email-delivery.ts` | The layout settings now carry the organization name, region line, logo address and product name. Header name falls back to the organization name; "Sent by X · Y" drops "· Y" when Y is X; the header's second line is the organization name (or the region line when the name already is the organization, nothing when neither adds anything). A stored logo address replaces the product symbol in the header (a web address as it is, a path on the site's own address; anything else falls back to the symbol). The footer help contact has no code default: a cleared contact is left out. The closing line of an account email is dropped when it is the product name from settings. |
| `components/email-header-preview.tsx`, `components/platform-settings-workspace.tsx` | The live header preview draws the same second line from the organization name and region line being edited. |
| `modules/communications/branding-copy.ts` (new) | "the {short name} event office", "{short name} event team" and "{short name} staff" for messages; generic wording when no short name is stored. Used by `messaging-repository.ts`, `transactional-messages.ts`, `staff-invitations/repository.ts`, `general-link-registrations/repository.ts` and the sign-in and security code emails. |
| Invites and notices | `organizations/area-coordinator-invites.ts`, `club-imports/invites.ts`, `club-applications/email.ts`, `visiting-clubs/email.ts`, `honors/instructor-domain.ts`, `staff-registration-drafts/link-email.ts`, `attendee-accounts/attendee-email.ts`, `security/security-check-code-email.ts`: organization name, product name (subject, body, closing line) and "{short name} staff" come from settings. |
| Contact fallbacks | `system-admin/forms-help-contact.ts` (Forms help: footer contact, else the homepage help contact, else the line is left out; `components/forms-help.tsx` and `components/security-check/security-check.tsx` follow), `forms/confirmation-email-status.ts` and `club-reports` closed-report message (club help address, `clubHelpEmail`), `event-info-cards` help card (club events), `club-orders/conference-email.ts` (orders address, else `clubHelpEmail`, else no staff copy), `invoices/delivery-domain.ts` (default payment line names the organization). |
| `components/error-boundary-view.tsx`, the four `app/**/error.tsx` boundaries | A client component shown when a page failed. Each boundary passes `supportEmail` from `useBranding()` (the club help address for staff and account pages, the general help address for public pages) and the wording "email the {short name} youth office" (`withThe` keeps "the" from doubling). A neutral short name reads "email the youth office" or "email the support team"; no address hides the line. |
| `components/club-report-form.tsx` | The closed-report note uses the club help address from branding (hidden when empty), like the server message. |
| `prisma/schema.prisma`, migration `20270199800000_email_help_neutral_defaults` | The footer help email and phone lose their column defaults. A fresh database still gets the IMSDA values from older migrations (the email layout settings and the part 1 backfill); a new conference's setup step (part 4) clears them. The seed sets them for the sample site. |

Still hard-coded after part 4b: see "Left for 4c" in the part 4b section below.

## Email and message text reads Platform settings (#2026, part 4a)

Every email and notice body, subject and closing line below takes the product name from `loadBranding()` (once per send,
on the transaction client inside a transaction) and passes it to the pure builder as `productName`. Nothing in these
files names a conference or the product; `tests/email-branding-2026-4a.test.ts` builds each message with the seeded,
an example and the blank settings and reads the source for stray literals. With blank settings the product name is the
neutral "Events", so a closing line reads "Events" and "Set up your Events account" reads naturally ("An Events account").

| Where | What changed |
| --- | --- |
| `communications/lockout-email.ts`, `account-email.ts` | Subject, body and closing line of the lockout and the account setup and reset emails use the product name ("An Events account" uses `withArticle`). |
| `communications/effective-delivery.ts`, `event-email-pause.ts`, `messaging-repository.ts`, `transactional-messages.ts` | `FALLBACK_CENTRAL_SENDER_NAME` is gone. A blank central sender name is the product name from the same settings read; an event with no settings row falls back to it too. |
| `communications/system-test-email.ts`, `system-report/email-tester-card.tsx` | The System report test email's subject, body and closing, and the card's "look for ..." lines, use the product name. |
| `communications/send-check.ts`, `email-preferences.ts`, `email-preferences-repository.ts`, `templates.ts` | The inbox-preview hint, the "opted out of all announcements" notes, the internal-recipient template description and the sample event name no longer name the product or the conference. |
| `background-checks/reminders-domain.ts`, `reminders.ts` | Sterling reminders (director and volunteer). |
| `baptism-follow-up/`, `calendar/deadlines.ts`, `deadline-reminders.ts` | Baptism notice; deadline reminder ("a friendly reminder from X"). |
| `club-forms/link-email.ts`, `links.ts`, `submission-alert.ts`; `health-records/link-email.ts`, `repository.ts` | Private link emails and the form submitted alerts. |
| `club-messages/domain.ts`, `repository.ts` | "Sent by X for Y through <product name>." footer. |
| `club-orders/conference-orders.ts`, `conference-repository.ts` | Order email to staff and the director's confirmation. |
| `club-teams/results-domain.ts`, `advancement-notices.ts`, `permission-repository.ts`; `club-transfers/repository.ts`; `organizations/club-role-notice.ts` | Advancement, permission request, transfer and club role notices. |
| `event-debriefs/`, `event-modules/request-email.ts`, `information-forms/submission-alert.ts`, `support/problem-report-copy-content.ts`, `registration-form-notifications/` | Debrief, feature request, information form, problem report copy and registration notification emails ("Open the registration in X"). |
| `honors/` (class change, restore, waitlist, watch), `lodging/notices.ts`, `general-link-registrations/repository.ts`, `staff-invitations/repository.ts` | Honors notices and the sender-name fallbacks. |
| `payments/repository.ts` | "Card refunds must be issued in Square. This site will update automatically ..." names no product. |

## Calendar, printed forms, PDFs and certificates read Platform settings (#2026, part 4b)

Each builder below is pure and takes the branding as a parameter; the caller reads `loadBranding()` once per render (on the
transaction client inside a transaction). With blank settings the wording reads naturally: no "undefined", no doubled
"the", and no empty line or label alone on a printed form. `tests/` cover the seeded, an example and the blank settings for
each builder.

| Where | What changed |
| --- | --- |
| `calendar/domain.ts` (`buildCalendarIcs`, `calendarFeedName`), `subscribe.ts`, `public-feed.ts`, the single-event `event.ics` route, the public calendar page | The feed's visible name (`X-WR-CALNAME`) and the "add to calendar" names are "<short name> calendar" (seeded: "Iowa-Missouri Conference calendar"; was "IMSDA conference calendar"), or "<product name> calendar" when the short name and the organization name are both blank, since a blank short name takes the organization name (all blank: "Events calendar"). `PRODID` is "-//<product name>//Calendar feed//EN". The event `UID` ending `@imsda-events` is kept on purpose: calendar apps match a repeat download to held events by UID, so changing it would show every event twice to current subscribers. |
| `calendar/widget.ts`, `app/(workspace)/admin/calendar/page.tsx` | The embed code's frame title is "<short name> upcoming events" ("Upcoming events" when the short name and organization name are both blank). The `imsda-embed` class is a technical hook for the embed script and stays. |
| `calendar/feed-fetch.ts` | Unchanged: the `User-Agent` of outgoing calendar imports names the software to the other site, is shown to no one, and some hosts allow or limit by it. |
| `club-teams/team-form.ts`, `team-form-repository.ts` | The form's heading is "<short name> Pathfinder" ("Pathfinder" when the short name and organization name are both blank); the "where to send it" line is "<organization name> · <youth office mailing address>  Email: <club help address>" with each unset part (and its separator) left out, and no line at all when there is neither an address nor an email; "register online from your club's page in <product name>". The mailing address is the new optional Platform setting `youthOfficeMailingAddress` (one line, up to 160 characters; migration `20270200200000_youth_office_mailing_address` adds the column with no default and writes no data; the seed sets the sample site's). |
| `reporting/club-packet-repository.ts` | The packet header is the product name (the `CONFERENCE_NAME` constant is gone). |
| `invoices/invoice-pdf.ts`, `delivery-repository.ts`, `registration-pdf/render.ts`, `repository.ts`, `registration-form-notifications/after-commit.ts` | PDF creator, producer and (registration PDF) author are the product name. The invoice stores it with its layout inputs so a rebuild gives the same bytes; an invoice stored before this change has no `layoutInputs.productName`, and a rebuild then uses the old creator text "IMAdventist" so it comes out byte-identical (`legacyInvoiceProductName`). |
| `club-certificates/logo.ts` and the two certificate print pages | The first logo choice is labelled with the product name and prints the stored logo when its address is on this site (else the symbol). Its stored value stays "imadventist" so saved links keep working. |

### Not built in 4b: needs a decision (built in 4d, see "Form templates and the setup step")

These hold the conference's own wording as a fixed constant that is stored or checked as an exact text, so branding them is a design
question, not a one-line change:

- `club-forms/definitions.ts`: the seeded club form templates are written to the database by `club-forms:sync` and compared with
  the code's version (`template-lock.ts`); the waiver, off-premises permission slip, photo release and TLT recommendation name
  the Iowa-Missouri Conference of Seventh-day Adventists (legal text).
- `information-forms/adventurer-templates.ts` and `verbatim-texts.ts`: static starting points (`formTemplates`) whose photo release
  must match an allowlist exactly, plus the "Youth Department at (515) 223-1197 or youth@imsda.org" line.
- `club-teams/team-form.ts` dates paragraph: "IA/MO Conference", "Mid-America Union" and "IA-MO Conference dates are different
  from the other Conferences in this Union" are the paper form's wording.

A likely design: name placeholders in the text, filled from `loadBranding()` when a template is synced or instantiated, with the
allowlist and the lock comparing the filled text.

## Page copy and technical names read Platform settings (#2026, part 4c)

Server components call `loadBranding()`, client components `useBranding()`, and pure builders take the branding (or just the
names they need) as a parameter. Where the text said "IMSDA" as the conference, the short name replaces it; where it said
"IMAdventist" as the product, the product name does. With blank settings the wording reads naturally ("conference system
administrators", "Events", no doubled "the"). `tests/branding-page-copy-2026-4c.test.ts` reads each changed file for stray
literals and builds the new wording with the seeded, an example and the blank settings.

| Where | What changed |
| --- | --- |
| `components/communications-workspace.tsx`, `announcement-broadcast-review.tsx`, `people-workspace.tsx`, `club-assignments-workspace.tsx`, `club-calendar.tsx`, `message-body-editor.tsx`, `import-workspace.tsx`, `login-form.tsx`, `install-card.tsx`, `saved-app-guide.tsx` | The sender-name default, "all <product name> announcements", the reviewed-reminder and request notes, the preheader help and preview, the email-header sample, "New to <product name>?", "Save <product name> to your Home Screen" and the saved-app icon names. The communications page's no-permission sample uses the product name as the sender. The preview manage link uses `example.org`. |
| `app/(workspace)/overview`, `more`, `components/workspace-shell.tsx`, `public-square-payment.tsx`, `square-payment-matching.tsx` | The development note ("the local <product name> database"), the shell's loading line, the Apple Pay sheet label ("<product name> registration") and the card-payment note. |
| `app/(public)/events`, `clubs`, `components/public-home-page.tsx`, `public-club-forms-view.tsx` | The eyebrow is the short name; the clubs page's sentence uses the region line (else the short name). |
| `modules/event-info-cards/domain.ts`, `repository.ts` | The header card's line above the event name is `organizationName` (the new `InfoCardsInput.organizationName`); the `CONFERENCE_EYEBROW` constant is gone. |
| `modules/events/readiness.ts`, `operational-readiness.ts`, `settings-layout.ts`, `modules/setup-help/event-setup-steps.ts` | "IMSDA.org information page" is "Public information link" (the field's own label); the placeholder-address advice no longer names an organization. |
| `modules/events/public-domain.ts`, `public-repository.ts`, `public-access/repository.ts` | `publicEventWebsiteLinks` takes the website from Platform settings; the one legacy event page is the path `/event/womens-retreat-3/` on that website (no website, no link). The path stays as grandfathered event data (`tests/shared-module-event-neutrality-155.test.ts`). |
| `access/no-access-copy.ts`, `app/no-access/page.tsx`, `communications/branding-copy.ts` | "an <short name> system administrator" / "event administrator" take the short name (`conferenceAdjective`, with `withArticle`); blank settings say "a conference system administrator". |
| `access/request-security.ts` | "This request must come from this site's own pages." The check is synchronous and used by every route, so it names no one. |
| `forms/builder-modules.ts`, `forms/definition.ts`, `event-templates/starters.ts`, `setup-help/system-setup-steps.ts`, `system-admin/platform-settings.ts` | "search the church directory", the Pathfinder Bible Experience starter description, the Cloudflare widget name step and the passkey domain example no longer name the conference. Comments in `people/`, `club-orders/`, `club-transfers/`, `event-clones/` and others were reworded. |

### Technical names

- **Passkeys and authenticator codes** (`access/` and `attendee-accounts/`, `passkeys.ts` and `mfa-service.ts`): a passkey's relying-party name is the product name. The authenticator label is still this site's host name; the old fixed fallback is the product name. The label is only text shown inside the person's authenticator app, and the code is made from the stored secret, so an entry saved earlier under another label keeps working and nobody needs to enroll again. (A passkey is tied to the relying-party **id**, the domain, which is unchanged; its name is only shown by the device.)
- **Square** (`payments/square-*`): the payment link's item name and a card payment's note are "<short name> registration <code>" (`squarePaymentDescription`; seeded: "Iowa-Missouri Conference registration WR26-0001", was "IMSDA registration ..."). A note is never read back as a code (a candidate must contain a digit), so payments taken earlier under the old wording still match. The in-app payment log text, the duplicate-charge alert, the System report's test link and the "taken outside <product name>" notes use the product name. The reconciliation report (also run from a terminal, so it cannot read settings) says "Recorded on this site."
- **`lib/brand.ts`**: `PRODUCT_NAME`, `PRODUCT_DESCRIPTOR`, `BRAND_CALENDAR_LABEL` and `BRAND_HOME_LABEL` are gone. Only the file paths of the product's own symbol remain (the files are named `imadventist-symbol*.png`; renaming them is a file move, not a branding change).
- **Account email sender** (`lib/env.ts`, `communications/account-email.ts`): `ACCOUNT_EMAIL_SENDER_NAME` has no default now. `getAccountEmailSender(branding?)` stays synchronous and uses the env value when set, else the central sender name (`defaultSenderName`, "IMSDA Events" on the live site and in the seed, read with the same branding), else the product name, else "Events". Every call site passes the branding it already read for the message body, on the same transaction client inside a transaction (one settings read per send). This was the least invasive of the two choices: an async twin would have needed the same edit at each of the 26 call sites. `docker-compose.yml` no longer defaults the variable to "IMSDA Events" (the central sender name gives the same name), and `.env.example` leaves it blank.
- **Content Security Policy** (`security/content-security-policy.ts`): the policy is built per request in `proxy.ts`, which cannot read Platform settings, so the list of sites that may frame `/embed/*` comes from `EMBED_ALLOWED_ORIGINS` alone. With none set, only this site may frame an embed (`'self'`); this is stricter than before (it named `imsda.org` and its subdomains). `.env.example` documents the variable with `example.org`. A site that frames embeds must set it. This deployment's `docker-compose.yml` still lists `imsda.org` as the default for both the build argument and the runtime value (deploy files are per-deployment configuration), so a plain compose deploy behaves as before; the `Dockerfile` ARG and the image workflow carry the same default.

### Left for 4d (all built or listed in "Part 4d", below)

Operations text, the legal and fixed texts, the TLT Application description, the event starters, the deploy defaults, the
`SIGNATURE_NAMES` clean-up list, the guard test, the new-conference setup step and the "later update" note were the 4d list.
Each is dealt with in the "Part 4d" section.

Pages whose visual-check pictures may change on the seeded site: Home (staff, "Loading ..." fallback is unchanged), `/` public home (eyebrow now "Iowa-Missouri Conference" with a hyphen, was an en dash), `/events` and `/clubs` (same eyebrow; the clubs sentence is unchanged), `/clubs/forms` (eyebrow), the public event page's header card if it shows the info cards (unchanged text), and the Communications page (sender name sample is unchanged for the seeded product name).

## Part 4d: built-in form text, the setup step and the guard (#2026, last part)

#2026 is complete with this part, except what is listed under "Remaining" and "Event content, not branding" below.

### Form templates and the setup step

**Design.** The conference's names in built-in form text are named placeholders in the code's text; the text is filled from
`loadBranding()` where a template is synced or a form is made from it (`modules/forms/branding-text.ts`, pure). Only these names
are replaced; any other brace text is left as it is and a filled value is never read for placeholders again:

| Placeholder | Filled with | Seeded value |
| --- | --- | --- |
| `{theOrganizationName}` | "the" + the organization name (never "the the") | the Iowa-Missouri Conference of Seventh-day Adventists |
| `{shortName}` | the short name | Iowa-Missouri Conference |
| `{abbreviation}`, `{abbreviationSlash}` | the new conference abbreviation setting ("EX-CO"), and the same with slashes when it is all capitals and hyphenated ("EX/CO") | IA-MO, IA/MO |
| `{youthDepartmentContactLine}` | "Questions? Call the Youth Department at <phone> or email <club help email>", with the call or email half left out when unset and the whole line (an empty description) when neither is | the line as before |

- **New setting `conferenceAbbreviation`** (Platform settings, up to 12 characters; migration
  `20270200300000_conference_abbreviation`, no default, no data written; the seed sets "IA-MO"). It exists because the paper
  Bible Experience form and release use "IA-MO" and "IA/MO", which are not the short name, and the seeded text had to stay
  byte-identical. Blank uses the short name without a trailing "Conference" ("Iowa-Missouri") when that is up to 17
  characters (what keeps the longest filled text inside the 500-character limit), else the capitals of its words. The limit keeps the longest filled text inside the form schema's length limits
  (a test fills every template with the longest names the settings allow).
- **Where it is filled.** Club form seeds: `filledClubFormTemplateSeeds(branding)`, used by `syncClubFormTemplates` (one settings
  read per sync). Other templates: `codeFormTemplates(branding)` and `codeFormTemplate(key, branding)` (now take the branding),
  read by the sync, the picker, the library and the editor; `getFormTemplate(key, branding)` fills with the neutral branding
  when none is given, so a placeholder never reaches a page. The team form fills its own paragraph and release notice.
- **The lock** (`template-lock.ts`) compares versions and sensitive keys, never wording, so it needed no change. The sync writes
  a template when it is missing or the code's version is newer, as before: a template already stored is **not** rewritten when
  a name changes. A template without a seed-file version (the TLT Application and most others) is versioned by content, but
  its sync compares the stored text with the code's text before the names are filled in (names left open), so a changed name
  never writes a version; only a change to the code's own wording does. A first creation gets the filled names, and a copy
  saved in the app is never touched. A test and a scratch-database run (migrate, sync, change the names, sync again) show no
  new version.
- **The hash pins** (`tests/seeded-form-templates-153.test.ts`) hash the template filled with the seeded settings; the pinned
  values did not change.
- **The exact-text allowlist** (`information-forms/verbatim-texts.ts`) holds the Adventurer photo release with its placeholder.
  A text is allowed when its words are exactly the allowlisted words, each placeholder holds a name (up to 150
  characters of anything the organization name setting allows, except line breaks and `{ } < >`), and the same name is used at every place; the information-form check also
  refuses a name that would itself read as sensitive. A form made under an earlier name keeps passing. Any edit to the wording
  still brings the sensitive-text check back.
- **Byte-identity with the seeded settings** is proved by `tests/branding-form-text-2026-4d.test.ts`: the SHA-256 of every club
  form seed, every built-in form template, the Bible Experience release notice, the Adventurer photo release and the youth
  contact line, taken from the text before the change. `tests/team-form.test.ts` already pinned the dates paragraph.

**Every text change** (names only; no body wording changed):

| Text | Before | After |
| --- | --- | --- |
| Pathfinder membership application, waiver of claims (1) | "the Iowa-Missouri Conference of Seventh-day Adventists" | `{theOrganizationName}` |
| Pathfinder photo and video release, two notes (6) | same | `{theOrganizationName}` |
| Adventurer photo and video release (6) | same | `{theOrganizationName}` |
| Off-premises permission slip, title | "Iowa-Missouri Conference, Pathfinder/Adventurer Club, ..." | `{shortName}, Pathfinder/Adventurer Club, ...` |
| TLT program recommendation, applicant note | "Iowa-Missouri Conference TLT leadership" | `{shortName} TLT leadership` |
| TLT Application (`tlt_application`) description | "Iowa-Missouri Conference Pathfinders. Apply for ..." | `{shortName} Pathfinders. Apply for ...` |
| Adventurer club application, first section description | "Questions? Call the Youth Department at (515) 223-1197 or email youth@imsda.org" | `{youthDepartmentContactLine}` |
| Bible Experience release notice (`PBE_RELEASE_NOTICE`, 2) | "IA-MO Conference Youth Department" | `{abbreviation} Conference Youth Department` |
| Team form dates paragraph | "The IA/MO Conference Area Bible Experiences ..." and "The IA-MO Conference dates are different ..." | `{abbreviationSlash}` and `{abbreviation}` |

**Event content, not branding** (left as it is, by design):

- `Camp Heritage` in the Bible Experience release notice, and the real dates, places and the "Mid-America Union Bible Experience"
  line in the team form's dates paragraph: they describe the event, and come from it.
- The generic words "Conference" and "Union" in those texts ("the Conference Bible Experience", "the other Conferences in this
  Union").
- `modules/event-templates/starters.ts`: the "Iowa-Missouri Music Festival" name (it must match the seeded form template,
  `prisma/seed-data/form-templates/music-festival.json`) and the festival's dates and venues; the guard lists it as event content.
- The Camp Meeting, Women's Retreat and Spring Camporee content and the lodging and supply templates the entrypoint syncs.

**New-conference setup** (`npm run branding:setup`, `scripts/setup-branding.ts`, `modules/system-admin/branding-setup.ts`):
sets every branding field from flags (or prompts in a terminal) and clears each one not given. A fresh database holds
these IMSDA values from older migrations, all in the Platform settings row: `organizationName` "IMSDA Events",
`defaultSenderName`, `emailHeaderName` and `emailClubHeaderName` "IMSDA Events", `emailHelpEmail` `support@imsda.org`,
`emailHelpPhone` `(515) 223-1197`, `shortName` "IMSDA", `productName` "IMAdventist", `productDescriptor` "Events & Club
Ministry", `regionLine` "Iowa and Missouri" and `clubHelpEmail` `youth@imsda.org`; no other table holds one (checked by
migrating a scratch database with no seed). Each value is checked with the Platform settings rules. It refuses to run when the
database has a registration, a staff account or a registrant account unless given `--force`, supports `--dry-run`, prints each
field it changed, never clears an existing passkey domain, and warns when built-in form templates already exist under the
earlier names. It must run before the first start, because the built-in forms take their names when first created. Documented
in `docs/SETUP-FOR-ANOTHER-ORGANIZATION.md` ("New conference setup": the flags, `EMBED_ALLOWED_ORIGINS`,
`ACCOUNT_EMAIL_SENDER_NAME`, the passkey domain and the deploy defaults that name the conference's host).

### Other changes in 4d

- **Operator alerts** (`operations/alerting.ts`, `discord-alerts-domain.ts`, `discord-alert-settings.ts`): the webhook text, the
  Discord bot name and the Discord test message name the site by the host of `APP_BASE_URL` (`alert-site-name.ts`) instead of
  "IMAdventist". They run from the server's configuration, so they do not read the database (an alert may be about the
  database). The webhook text now reads "[URGENT] <host>: ...", was "[URGENT] IMAdventist: ...". `buildDiscordPayload` and the
  test message take the site name.
- **Platform settings page**: the "Saved now; pages and emails start using it in a later update." effect note is now "Shown on
  pages, emails and printed forms right away." (no similar note remained), and the new abbreviation field is on the page.
- **Examples**: the abbreviation help uses "EX-CO"; the SNS topic example in an environment error is `example-ses-events`.
- **`scripts/refresh-local-demo.ts`** reads the template through `getFormTemplate`.

### The guard (`tests/branding-literal-guard-2026-4d.test.ts`)

Reads every string, template and JSX text (not comments or identifiers) in `app/`, `components/`, `modules/` and `lib/` and
fails on IMSDA, Iowa-Missouri (hyphen or dash), IA-MO, IA/MO, imsda.org or IMAdventist. The allowlist is by file and pattern with
a reason, and an entry that matches nothing fails, so it cannot go stale. It allows: browser storage keys, cookie and header
names, token prefixes, signing and key-derivation labels and stored reference prefixes, database session settings that triggers
read, the password denylist words, the calendar UID suffix and Content-ID domain, the calendar-import `User-Agent`, the
`imsda-embed` class, `imsda-message-body` and the `--imsda-*` tokens, the `imadventist-*` image paths and the stored logo
choice value, the QR and calendar download file names, `SIGNATURE_NAMES`, the legacy invoice product name, GitHub repository
links, the conference host's own server file and variable names in the heartbeat and backup steps, and the Music Festival event
content. Each is a name a visitor never reads, or one that data already saved depends on.

### Remaining

- A site that frames embeds must set `EMBED_ALLOWED_ORIGINS`; the `Dockerfile`, `docker-compose.yml` and the image workflow still
  carry this deployment's defaults (they are deploy configuration, now documented for a new conference).
- Built-in forms already stored keep the names they were created with, however the settings change (a wording change is a
  reviewed version bump), including the forms versioned by content. On this deployment the next deploy writes nothing new for
  them, whatever names are stored. The team form and other request-time text follow Platform settings immediately.
- Docs, scripts, tests, the seed and migrations keep their own examples; `docs/platform-documentation/` still names IMAdventist.

## #2026 part 2: public pages, page chrome and metadata

Built on `loadBranding()`. Server pages call it; client components read it through `BrandingProvider`/`useBranding()`
(`components/branding-provider.tsx`, set once in `app/layout.tsx`), and small copy uses `<BrandShortName />`,
`<BrandProductName />` or `<BrandOrganizationName />`. Without a provider (a test) the neutral defaults apply.

| Area | What changed |
| --- | --- |
| Logo and wordmark | `BrandLink` shows the stored product name and descriptor (a blank descriptor hides its line), the stored logo (falling back to the product symbol when none is set or the address cannot be loaded), and names itself "<product name> calendar" / "home". The club, coordinator, account and staff headers use its `section` and `labelSuffix` props instead of writing the name. |
| Metadata | `app/layout.tsx` (title, template, description, application name, apple icon), `app/(workspace)/layout.tsx` (staff saved-app title), `app/page.tsx`, the calendar, events, event, clubs, club forms, register-a-club, manage, recover-registration, registrations, unsubscribe, sign-in, sign-up, forgot-password, certificate and authenticator-help pages are `generateMetadata` and read the settings. The root layout already renders per request (it reads the nonce), so reading settings there changes nothing about static generation. |
| Saved app | `/site.webmanifest` and `/staff.webmanifest` build from the stored product name, region and logo (`lib/site-web-app.ts`, `lib/staff-web-app.ts`) and are `force-dynamic`. |
| Public copy | "Contact <short name>" (event page, manage page, finish, not-found and unsubscribe pages) comes from the general help address, else the website, else it is hidden. "Browse events" goes to `<website>/events/` when a website is set, else to this site's `/events`. The calendar eyebrow and region sentence, event and club-form eyebrows, "<short name> event" labels, invite, scanner, directory and payment copy use the stored short name, region or organization name. The details link names the host of the event's own link. |
| Examples and placeholders | `imsda.org` examples in staff form placeholders and help became `example.org`; copy that named IMSDA.org now says "the conference website". |
| Seed | `prisma/seed.ts` also sets `publicWebsiteUrl` so the seeded site keeps its Contact link. |

Visible differences on the seeded site (the visual baselines `public-calendar*.png` and `public-event-page.png` change by
these words only): the calendar eyebrow and the event hero eyebrow read "IMSDA" and "IMSDA event" (were "Iowa-Missouri
Conference" and "Iowa-Missouri Conference event"), and the event page's contact link goes to the website address.

### Left for parts 3 and 4

- Part 3 (emails and fallbacks): `components/error-boundary-view.tsx`, `components/email-header-preview.tsx` ("Iowa-Missouri
  Conference" sample line), `components/communications-workspace.tsx` preview links on `events.imsda.org`,
  `app/(workspace)/communications/page.tsx` empty-state sender names, `app/(workspace)/admin/system-report/email-tester-card.tsx`
  ("IMAdventist test email"), the `DEFAULT_CLUB_HELP_EMAIL` and help-contact literals, `modules/**`.
- Part 4 (PDFs, calendar feed, guard test): `modules/security/content-security-policy.ts` default frame origins
  (`https://imsda.org`), `modules/club-certificates/logo.ts` ("IMAdventist" certificate logo choice), PDF and print headers,
  `lib/brand.ts` name constants once the email code stops using them, and the guard test for literals.
- Kept on purpose (named in #2026): authenticator issuer and passkey `rpName` ("IMSDA Events") in
  `modules/access/` and `modules/attendee-accounts/`.
- Known limit: the page Content-Security-Policy allows images from this site only, so a stored logo address on another
  host does not load in the browser; the header then shows the product symbol. A logo served from this site works.

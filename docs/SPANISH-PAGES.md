# Spanish pages (#2057, phase 1)

Platform settings has a switch, **Spanish pages (draft wording)**. It is off by default, and while it is off the site
shows only English.

## Before turning it on

**The Spanish wording in `modules/i18n/messages/es.ts` is a machine draft.** A fluent speaker must review every line
first. No legal or consent wording was written; do not add any without approved text.

## What is translated

When the switch is on, a visitor can choose English or Español (kept in the `site-language` cookie) on:

- `/sign-in`
- `/account/sign-up`, `/account/forgot-password`, `/account/verify-email`, `/account/sign-in/code`
- `/account` (the account home)
- `/account/registrations` (My registrations, its cards and the contact change)
- `/account/profile` (Edit profile: the page text, the verified email explanation and the usual details form)
- `/manage/…` (the private registration link page, its contact form and the "link no longer active" page)
- `/events/<event>` (the public event page: its own labels, registration status lines and opening or closing dates)

Also translated on those pages:

- the top bar on the event page, the sign-in pages and their loading and "not published" screens (tabs, Help, Sign in
  and Menu), and on the translated account pages the account top bar, account tabs and account menu (the private
  registration link page has no top bar);
- registration status words and money labels (for example "Confirmed", "Paid in full", "Amount due now");
- loading, error and "not published" screens;
- on the private page: shirt sizes, files, attendee passes, online sessions, session sign-up and the optional account
  offer (the file, pass, session and shirt parts show only when the event uses them).

Still English on those pages, and marked `lang="en"`:

- everything staff wrote (event names are left as they are; descriptions, forms, announcements, notices, content
  blocks, footers, contact labels), club event info cards, the club director notice and honor names;
- dates and times the server writes on the event page, the private page's date and time boxes, and server messages
  with no line in the message files;
- the notes about uploading insurance or medical files, what a pass QR code contains and how account email matching works;
- payment terms and sentences, price notices, card payment, merchandise, cancellation and refund wording (including
  "Successful payments, net of refunds"), photo and other consent, health and privacy wording;
- on the private page: the group editor, classes, lodging, responsible adult, registration answers, wallet buttons,
  and the "Keep this link private" note;
- invites, announcements in the account, staffing, the install card, the PayPal notice, the two-step banner, the Help
  popup, and the account role cards of other roles;
- in the top bar: the logo's accessible name, extra site links staff added, and on account pages any button with no
  Spanish line (such as System management);
- two-step sign-in, passkeys, signed-in devices, photos, leader directory and youth contact choices.

Not translated yet: registration, class sign-up, club honors, two-step setup, the events list, calendar and club
ministry pages, event website addresses and event website extra pages, the event preview, day passes, and the loading
screens of untranslated pages. A few accessible names (the logo link, the directions list) are still English.

## How it works

- `modules/i18n/translate.ts`: `{name}` placeholders, ICU-style plurals (`Intl.PluralRules`), `Intl` dates, English
  fallback. No library.
- `modules/i18n/messages/en.ts` lists every line; `es.ts` must have each one.
- A translated page sits in `PageLanguage` and is listed in `modules/i18n/paths.ts`, so `<html lang>` matches it.
- `tests/spanish-pages-2057.test.ts` fails on a missing Spanish line or on screen text written into a translated file.
- Parts that English-only pages also draw (top bar, private page sections, event page) keep their English words and
  look them up in the `ui.*` lines (`lib/ui-words.ts`), so English pages load no message files.
  `tests/spanish-pages-shared-words-2057.test.ts` fails on a word with no line.
- Loading, error and not-found screens get their words from the root layout (`components/i18n/screen-words.tsx`).

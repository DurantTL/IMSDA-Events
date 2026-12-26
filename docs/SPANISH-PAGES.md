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

Still English on those pages, and marked `lang="en"`:

- the top bar and account tabs, invites, announcements, staffing, the install card, the PayPal notice;
- registration status and money words, dates and times the server writes, event details staff wrote, and server
  messages with no line in the message files;
- payment, merchandise, cancellation, refund, photo and other consent, health and privacy wording;
- two-step sign-in, passkeys, signed-in devices, photos, leader directory and youth contact choices;
- on the private page: the group editor, classes, shirt sizes, lodging, responsible adult, registration answers,
  files, attendee passes, online sessions and the optional account offer.

The loading and error screens, the public event page, registration, class sign-up, club honors and two-step setup are
not translated.

## How it works

- `modules/i18n/translate.ts`: `{name}` placeholders, ICU-style plurals (`Intl.PluralRules`), `Intl` dates, English
  fallback. No library.
- `modules/i18n/messages/en.ts` lists every line; `es.ts` must have each one.
- A translated page sits in `PageLanguage` and is listed in `modules/i18n/paths.ts`, so `<html lang>` matches it.
- `tests/spanish-pages-2057.test.ts` fails on a missing Spanish line or on screen text written into a translated file.

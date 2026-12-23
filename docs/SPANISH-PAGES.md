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

Still English on those pages, and marked `lang="en"`: the top bar and account tabs, registration cards and the amount
due, invites, announcements, staffing, the install card, the PayPal notice and the Security check. Server messages not
in the message files also show in English. Two-step setup, the youth sign-up, registration, class sign-up, club
honors, payment and consent pages are not translated.

## How it works

- `modules/i18n/translate.ts`: `{name}` placeholders, ICU-style plurals (`Intl.PluralRules`), `Intl` dates, English
  fallback. No library.
- `modules/i18n/messages/en.ts` lists every line; `es.ts` must have each one.
- A translated page sits in `PageLanguage` and is listed in `modules/i18n/paths.ts`, so `<html lang>` matches it.
- `tests/spanish-pages-2057.test.ts` fails on a missing Spanish line or on screen text written into a translated file.

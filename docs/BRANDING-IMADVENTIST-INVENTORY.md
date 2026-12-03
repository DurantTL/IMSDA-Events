# IMAdventist branding inventory (#1549)

The product name is **IMAdventist** and the logo is the approved symbol `public/brand/imadventist-symbol.png`.
Since #2026 the names, descriptor, region line, help addresses and logo are read from Platform settings through
`loadBranding()` (`modules/system-admin/branding.ts`; rules in `branding-domain.ts`); `lib/brand.ts` holds only the file
paths of the product's own symbol (the default when no logo is stored) and the older name constants that the email code
still uses until part 3 of #2026 lands. `components/brand-link.tsx` draws the stored logo, or the symbol when none is set; the old capital-I mark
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

<div align="center">

<img src="docs/readme/imadventist-symbol.png" alt="IMAdventist symbol" width="112" height="112">

# IMAdventist

**Events & Club Ministry for the Iowa-Missouri Conference of Seventh-day Adventists**

One place to find events, register a family or a whole club, run check-in, and keep Pathfinder and Adventurer club records up to date.

[![CI](https://github.com/DurantTL/IMSDA-Events/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/DurantTL/IMSDA-Events/actions/workflows/ci.yml)
![Next.js](https://img.shields.io/badge/Next.js-App_Router-003B5C?logo=nextdotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-582C83?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-003B5C?logo=postgresql&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-6-582C83?logo=prisma&logoColor=white)

[**Live site**](https://events.imsda.org) · [**Training pack**](docs/platform-documentation/2026-11-05/README.md) · [**Roadmap**](https://github.com/DurantTL/IMSDA-Events/issues/98) · [**Developer guide**](docs/DEVELOPING.md)

</div>

<p align="center">
  <img src="docs/readme/hero.jpg" alt="IMAdventist on a computer and two phones: the public home page, a club director’s home, and event check-in" width="100%">
</p>
<p align="center"><sub>Every picture on this page comes from a test copy with made-up people.</sub></p>

## What it does

| | |
|---|---|
| 🗓️ **Events** | Public event pages and a conference calendar, registration for one person or a household, waitlists and promo codes |
| 💳 **Payments** | Card, Apple Pay and Google Pay through Square, pay later, invoices to churches, refunds and audit history |
| ✅ **On the day** | QR passes, check-in that keeps working when the connection drops, name badges, lodging and meals |
| ⛺ **Clubs** | Rosters, forms, monthly records, honors, orders and whole-club event registration |
| ✉️ **Keeping in touch** | Email templates and announcements, an optional community for each event, help and a support page |

## Families and members

Find an event, register everyone at once, and keep every registration in one account, with private change links and QR check-in passes.

<p align="center">
  <img src="docs/readme/families.jpg" alt="An event page for Women’s Retreat 2026 and its registration form with a running total" width="100%">
</p>

## Club directors and deputies

The roster, what needs doing next, and everything the club files with the conference, on a computer or a phone. Birth dates are encrypted.

<p align="center">
  <img src="docs/readme/clubs.jpg" alt="A club home page with next steps, beside the club roster on a phone" width="100%">
</p>

## Area Coordinators

See every club in one place, view only: who is missing what, monthly records, points and event headcounts, plus team approvals and new club applications.

<p align="center">
  <img src="docs/readme/coordinators.jpg" alt="The Area Coordinator club overview beside a club’s monthly records" width="100%">
</p>

## Event staff and administrators

A no-code form builder, registrations and money, check-in, lodging, meals, honors weekends, messages and reports.

<p align="center">
  <img src="docs/readme/staff.jpg" alt="The staff event home with setup steps beside the check-in screen" width="100%">
</p>

## Optional extras

These stay off until someone turns them on, for one event, one club or the whole site. Some also need server setup or an approval first.

| Extra | Turned on by | What it adds |
|---|---|---|
| [Event websites](docs/EVENT-WEBSITE-ADDRESSES.md) | Event staff | Its own menu, look and pages for an event. A separate web address needs server setup. |
| Event community | Event staff | Posts, photos and replies for registered attendees with accounts, still readable for a year after it closes |
| [Club group chat](docs/CLUB-GROUP-CHAT.md) | System administrator | Standing groups for screened club leaders and staff |
| [Club card payments](docs/CLUB-CARD-PAYMENTS.md) | Club director, with conference approval | Money goes into the local church’s own Square, Stripe or PayPal account |
| Quizzes and volunteer courses | Club director or deputy | Practice quizzes, and short training courses written by the conference |
| Club tools | Club director or deputy | Calendar, units, money records, equipment, documents, certificates and more |

## Safe with young people’s records

- **Permissions on the server.** Pages and actions check the event or club role before reading or writing.
- **Two-step sign-in** is required for administrators and for club pages that hold youth records.
- **Sensitive data is encrypted.** Birth dates and secrets are sealed; passwords and private links are stored only as digests.
- **Health records are off by default** until the conference switches them on after its own setup steps.
- **Careful by default.** Card payments start in test mode, and deletes and cancels ask first.
- **Readable and accessible.** Large tap targets, visible focus and phone layouts are checked automatically. See the [site rules](docs/SITE-RULES.md).

## Documentation

| | |
|---|---|
| 🎓 **[Training pack (November 2026)](docs/platform-documentation/2026-11-05/README.md)** | Getting-started deck, presenter notes, quick-start handout and screenshot gallery |
| 🛠️ **[Developer guide](docs/DEVELOPING.md)** | Local setup, checks, the route list and how the code is laid out |
| 📏 **[Site rules](docs/SITE-RULES.md)** | Every approved look, behavior and sign-in rule, each with its test |
| 🎨 **[Design system](docs/DESIGN-SYSTEM.md)** | Colors, type, components and layout |
| 🚀 **[Deploy with Docker](docs/DEPLOY-DOCKER.md)** | Production setup, backups and the uptime monitor |
| 🏛️ **[Setup guide for another organization](docs/SETUP-FOR-ANOTHER-ORGANIZATION.md)** | Run your own copy, events only or club ministry only |
| 🧱 **[Architecture decisions](docs/decisions/)** | Why the system is built the way it is |
| 🗺️ **[Roadmap (#98)](https://github.com/DurantTL/IMSDA-Events/issues/98)** | What comes next, in order |
| 🤝 **[Contributor and agent guide](AGENTS.md)** | Repository map, checks and workflow rules |

## License and credit

Copyright © 2026 Iowa-Missouri Conference of Seventh-day Adventists. All rights reserved. This is **not open source**: running, copying or changing it needs written permission, and permitted copies must show the credit line in the license. Caleb Durant and Jonathan Swena manage IMAdventist and handle all support at [support@imsda.org](mailto:support@imsda.org). Read [LICENSE](LICENSE) for the terms and how to ask.

---

<p align="center"><sub>IMAdventist is built for the Iowa-Missouri Conference of Seventh-day Adventists. Questions: <a href="mailto:support@imsda.org">support@imsda.org</a></sub></p>

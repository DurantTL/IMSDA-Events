# Navigation map (#428)

How back links, "reached from more than one place," and the staff nav
groupings work, so later pages follow the same pattern. For the list of every
page, who it is for and where it is in the menus, see the site map
([SITE-MAP.md](SITE-MAP.md), #1558).

## Staff workspaces (#1565)

The staff shell has no sidebar. A branded header (the IMAdventist symbol, "Find a
page or task", Help & learning, Create, notifications and the account menu) sits
over an 88px icon rail of at most five areas today: Events, Clubs, People, Reports and
Admin (Home joins when #1568 builds its pages). An area shows when at least one
of its tabs is a page that area owns, and its rail item opens its first such tab,
so the item you click is the one that lights.
Below the header the page column has that area's one row of tabs, or inside an
event the event's seven tabs (Event home, Registrations, Check-in,
Communications, Money, Reports, Event setup). Views inside a tab are a bordered
button strip of at most five; Payments and Refunds live only under Money. The
two reserved event tabs, Operations and Safety, are supported by
`components/staff-event-tabs.ts` but have no route yet, so none is drawn.

The area and tab model is `components/staff-areas.ts`. It looks every label and
route up in the existing registries (`systemNavGroups`, `clubsAdminGroups`,
`eventsAdminHomeItem`, `navigation`), so a renamed or removed page fails a test
instead of leaving a dead tab. `components/staff-navigation-model.ts` turns that
into everything the shell draws (the rail, the row, the phone bar and the More
sheet), and `tests/mobile-directory-parity.test.ts` reads the same function to
prove a phone and a desktop reach exactly the same pages. Nothing in it grants
access: every page keeps its server guard.

Each page belongs to one place for the "where you are" marking, so there is one
`aria-current="page"` across rail, tabs and views. A page two tabs list is the
same page: Monthly Records is owned by Clubs and Event administration by Events.
The Admin tabs Events, Clubs, People, Forms and Catalogs and settings open the
group's first reachable page until the hub pages exist (#1569).

Below 1024px, and whenever a row would not fit (a ResizeObserver compares the
row's width with its line), the row is a menu line: the current tab with its
underline and an "<Area> menu" or "Event menu" button that opens the full list,
a sheet on a phone and a dialog on wider screens. Both are in the page, so the
stylesheet decides without a layout shift, and no row scrolls sideways. "Where
you are" is the rail's gold everywhere in staff (the rail edge, the 4px tab
underline, the menu line, the current list item, the phone bar's top bar); the
club portal keeps purple.

The phone bar is Home (the person's main dashboard, current only on exactly that page), Events, Check-in, Clubs and More, filtered by access. More
lists "This event" first inside an event, then the other areas and the event's
tools. The account menu is the workspace switcher: it lists only the workspaces
the signed-in person holds (`staffWorkspaceOptions`) and needs no second
sign-in. Linking separate accounts is not part of it.

Events has no "All events" tab yet; staff open an event from the Events row's
"Open an event" picker and switch from the event bar. Clubs and System do not
require an event. Every move, including the event pickers and the brand link
(which opens `/calendar`), goes through the unsaved-changes guard.

The desktop Create menu opens authorized existing event and form tools. It does
not publish records. Section headers on admin pages keep their local views and
parent links; the section's tabs are the shell's row.

See [the generated staff route matrix](STAFF-WORKSPACE-ROUTES.md) for the
old-to-new map of every page pattern, the pages that used to be reached only
through other pages, and what is left out until built. Regenerate it with
`npx tsx docs/generate-staff-workspace-map.ts` after changing the existing
registries or adding a staff page. Keep URL aliases, server guards, search
predicates and module states with their current owners.

## Back links

Every page below a section's top level gets a back link to its parent, with
a label that names the destination — never a bare "Back."

- **`lib/return-to.ts` exports `safeReturnTo(value, fallback)`.** It only
  ever returns `value` when it is a same-site relative path: starts with a
  single `/`, never contains `//` or a backslash anywhere, has no control
  characters, and is never an API route (`/api` or `/api/...`) — checked on
  the raw value and on it decoded, repeatedly, to catch encoded and
  multiply-encoded tricks like `%2F%2F`, `%5C`, or `%2525252F%2525252F`. If
  decoding is still changing the string when the round limit is reached, the
  value is rejected rather than accepted on an unstable form. Anything
  unsafe — an absolute URL, a protocol-relative URL (`//evil.com`),
  `javascript:`, a backslash trick, an API route — falls back to the page's
  default parent. See `tests/return-to.test.ts` for the exact accepted and
  rejected cases.
- **`lib/return-to.ts` also exports `allowedReturnTo(value, allowed, fallback)`.**
  Stricter than `safeReturnTo` alone: accepts `value` only when it is both a
  safe relative path *and* exactly one of `allowed` — a small, page-specific
  list of known parents. Every page below that accepts a `from` param uses
  this, not `safeReturnTo` alone, so `from` can never steer the link to an
  arbitrary same-site path, only to a place that actually links here.
- **`components/back-link.tsx` exports `BackLink`,** a small wrapper around
  `next/link` with an arrow icon. Use it everywhere instead of a one-off
  `<Link>`, so every back link looks and reads the same.
  - `variant="portal"` (the default) matches the club portal's quiet text
    link (`text-button`).
  - `variant="staff"` matches the staff workspace's button row
    (`secondary-button`).

```tsx
import { BackLink } from "@/components/back-link";

<BackLink href={`/account/clubs/${organizationId}`}>Back to {club.name}</BackLink>
<BackLink href="/admin/organizations" variant="staff">Back to Clubs and churches</BackLink>
```

### When a page can be reached from more than one place

A few staff pages are opened from two different parents — the directory (or
a reports grid) and a club's own overview page. For those, the linking page
appends `?from=<encoded path>` to the URL it opens, and the destination page
reads `searchParams.from` and validates it with `allowedReturnTo` against
its own exact, known list of parents (not `safeReturnTo` alone — a merely
"safe" path that isn't one of this page's real parents still falls back):

```tsx
// Linking in from a club's own overview page:
const clubHref = `/admin/organizations/${organizationId}/club`;
<Link href={`/admin/organizations/${organizationId}/directors?from=${encodeURIComponent(clubHref)}`}>Club admins</Link>

// On the destination page:
const clubHref = `/admin/organizations/${organizationId}/club`;
const backHref = allowedReturnTo(from, [clubHref], "/admin/organizations");
const backLabel = backHref === clubHref ? `Back to ${club.name}` : "Back to Clubs and churches";
```

Pages using this today:

| Page | Default parent | Only other allowed `from` |
| --- | --- | --- |
| `/admin/organizations/[organizationId]/profile` | `/admin/organizations` | `/admin/organizations/[organizationId]/club` |
| `/admin/organizations/[organizationId]/directors` | `/admin/organizations` | `/admin/organizations/[organizationId]/club` |
| `/admin/clubs/reports/[organizationId]/[month]` | `/admin/clubs/reports?year=…` | `/admin/organizations/[organizationId]/club` |
| `/more/clubs/reports/[organizationId]/[month]` | `/more/clubs/reports?event=…` | `/more/clubs/[organizationId]?event=…` |

## Club portal (`app/(public)/account/(portal)/clubs/[organizationId]/...`)

The club's own home page (`/account/clubs/[organizationId]`) is the section's
top level; every page below it has a `BackLink` to the club home page, named
with the club: "Back to {club.name}". Deeper pages point one level up:

- `roster`, `profile`, `team`, `notes`, `reports`, `events` → "Back to
  {club.name}" (the club home page)
- `reports/[month]` → "Back to monthly reports" (the reports list)
- `events/[eventId]` → "Back to club events" (the events list)
- `events/[eventId]/packet`, `events/[eventId]/schedule` → "Back to
  {eventName}" (the event registration page)

The club home page itself links back to `/account/clubs` ("All my clubs"),
but only when the signed-in person actually directs more than one club —
otherwise there's nowhere else for that link to usefully go.

The Area Coordinator portal (`app/(public)/account/(portal)/area/...`)
follows the same pattern: `area/[organizationId]` → "All clubs";
`area/[organizationId]/reports/[month]` → "Back to {club.name}".

## Staff club and organization pages

- `admin/organizations` (the clubs and churches directory) → "Back to system
  administration"
- `admin/organizations/[organizationId]/club` (a club as its director sees
  it) → "Back to Clubs and churches"; its own links to Club admins, Club
  profile, and each monthly report pass `from` back to itself
- `admin/organizations/[organizationId]/church-clubs` (Church club summary, #1711: a church's clubs for a club year, read
  only, printable on one page; names, counts, events and Monthly Record statuses, never birth dates, health, guardian or
  contact details; system administrators and Clubs Administrators only) → "Back to Clubs and churches" (Club summary in
  the Clubs view). Opened from the church row in the directory and from the sponsoring-church link on a club page
- `admin/clubs/reports` (back link: the Monthly Records tab),
  `admin/organizations/background-checks` → "Back to Clubs and churches"
- `admin/clubs/import` and `admin/clubs/health-import` (the health one only while the Health Record feature is on) are
  views of the Clubs tab Club summary (the Club directory) → "Back to Club summary", with a Preview,
  Review, Results step list (#1589)
- `more/clubs` (a Pathfinder event's club oversight) → "Back to More"
- `more/clubs/[organizationId]` → "Back to clubs"; its links to each monthly
  report pass `from` back to itself
- `more/clubs/reports` → "Back to clubs"
- `more/club-assignments`, `more/honors`, `more/event-content` → "Back to
  More"

## Staff navigation grouping

`components/staff-navigation.ts` is the single source both the desktop
sidebar and the phone directory read (#475), so the two destinations can't
drift: a static `navigation` list (href, label, required permission,
sidebar group), plus `resolveClubsAndChurchesEntry` for the one destination
whose target depends on the signed-in user (system admin vs. club-oversight
event manager) rather than a fixed permission. Nobody sees a link they
couldn't already reach before this grouping existed — every group's
visibility condition is exactly what gated that destination before.

- **Sidebar (`components/app-shell.tsx`):** the primary nav groups its
  destinations under six headings — **Events, Clubs and churches, People,
  Finance, Communications, System** — reading `navigation` from
  `components/staff-navigation.ts`; a heading only renders when at least one
  item under it is visible for the signed-in user and selected event.
  Dashboard stays pinned above every group; More stays a catch-all after
  them, since it spans several groups.
  - **Clubs and churches** and **System** are computed per render, not
    static list entries, because their destination and visibility depend on
    the signed-in user and the selected event:
    - `resolveClubsAndChurchesEntry` shows the entry only when the selected
      event has a CLUB audience (#481) and the user has club oversight of it
      (a system admin or an EVENT_ADMIN — the same rule
      `resolveClubOversight` in `modules/club-rosters/event-oversight.ts`
      uses). It points system admins at `/admin/organizations` and an
      EVENT_ADMIN at `/more/clubs?event=…`. On a GENERAL event nobody sees
      it, system admins included; they still reach `/admin/organizations`
      from System management. `WorkspaceLayout`
      (`app/(workspace)/layout.tsx`) computes this `clubOversight` flag per
      event, server-side, from the event's audience (not its billing mode), the
      same way `more/page.tsx` does, and passes it on each `ShellEvent`.
    - System holds the same "System management" destination (`/admin`) as
      the existing "Global administration" callout above it — system admins
      only.
  - The **mobile tab bar** keeps its own, separate order — Home, People,
    Payments, Promos, Check-in, Emails, More — regardless of the sidebar's
    grouping, and never shows Clubs and churches or System
    (`mobileNavigationOrder` in `components/staff-navigation.ts`).
- **More page (`app/(workspace)/more/page.tsx`), the phone directory (#475):**
  its cards are grouped under four headings — **Event tools, People & clubs,
  Sales & content, Reports** — a different grouping from the sidebar's,
  matched to how staff described the tasks they look for on a phone. It is
  the complete set of destinations reachable from the desktop sidebar that
  aren't one of the six bottom tabs, so together the bottom tabs and this
  page reach exactly what the sidebar reaches, for every role
  (`tests/mobile-directory-parity.test.ts`):
  - **Event tools:** Event settings, Attendee setup, Tags, Honors Weekend classes,
    Registration forms, Seminar assignments.
  - **Sales & content:** Public content, Merchandise, Promo codes, Attendee
    community.
  - **People & clubs:** Staff, Clubs and churches (on a CLUB-audience event
    only, #481 — two cards: the system-admin directory at
    `/admin/organizations`, and the event's club oversight at `/more/clubs`
    for anyone with club oversight, titled "This event's clubs" for a system
    admin who sees both; on a GENERAL event neither shows, for any role),
    Club assignments, Import registrations.
  - **Reports:** Operational reports, Operational health.
  - Attendee setup and Tags reuse the sidebar's own required permission via
    `requiredPermissionFor("/more/attendee-configuration")` and
    `requiredPermissionFor("/more/tags")` (both `components/staff-navigation.ts`)
    instead of naming `CONFIGURE_EVENT` a second time. A group renders only
    when at least one of its cards is visible.
- **System Command Center (`app/(workspace)/admin/page.tsx`):** its header
  actions (Create event, Team, Accounts, Platform settings, Churches and
  clubs, Honor catalog, Conference calendar, Sterling Volunteers, Refresh) now wrap
  onto additional lines instead of being clipped by the hero's rounded
  corners, on both desktop and phone widths
  (`app/(workspace)/admin/system-admin.module.css`).

- **Admin sidebars (#1245):** every collapsible sidebar group starts closed; only the group holding the current page
  opens, and a viewer's open/closed choices are remembered per browser. Item labels are the pages' own titles.
  - **System** (`systemNavGroups`): Events (Create an event, Conference calendar, Copy from a past event, Event
    templates, Archived events), Clubs (Clubs and churches, Monthly Records, Club summary, New club
    applications, Club member transfers), People, Forms, Catalogs and settings. `/admin/calendar` is listed once, as
    "Conference calendar" (it creates events from calendar items and manages the public calendar; this replaced the
    #1180 pair "Create event from calendar item" and "Manage public calendar"). The `/admin` dashboard's Common tasks
    use the same labels. Work contexts, the phone System menu and the old-to-new route table
    (`components/route-mapping.ts`) are described in `tests/admin-context-1180.test.ts`.
  - **Clubs** (`clubsAdminGroups`): one ungrouped Club administration link, then Clubs (Club summary, Club member
    transfers, Sterling Volunteers, Honor catalog, Club supply catalog, Import clubs, Import health records), Records
    and points (Monthly Records, Club Year-End Reports, Points), Club events, Forms and Applications (New club
    applications, Club invites). Monthly Records, Points and Club events link to tabs of the Club summary (Monthly Records lights, with the review list under it, #1552; the review list is opened from that tab's "Review monthly records" button). A club
    year picker (a plain GET form with a Show button) sits under the search; the year-aware links keep `?year=`. The
    search finds these pages in the Clubs view only. The phone bar stays a flat list of pages.
  - **Events:** an Event administration link tops the sidebar and lights on `/events-admin`; the role pill's badge is
    the dashboard's Need attention total (`countEventsAdminWaiting`).
  All of this is view-only: each page and route keeps its own server gate.

## TLT directory (#1686)

An extra tab, **TLT directory**, in the coordinator's Club coordination menu (`/account/area-clubs/tlt`, with Manage lists
at `/account/area-clubs/tlt/lists` and the club-year Year move-up review at `/account/area-clubs/tlt/move-up`). It is shown only to the TLT director: an Area Coordinator whose **TLT director
setting** is on. Only a system administrator switches it (Staff and access, the coordinator's row; audited both ways).
Removing the Area Coordinator role switches it off, and granting the role again does not bring it back.

- **Gate:** `currentTltDirector()` in `modules/tlt-directory/access.ts`: active grant, setting on, second sign-in step
  passed. A system administrator "acting as" a coordinator has no access, not even to read. Pages and the three POST routes
  under `app/api/attendee/area-clubs/tlt-directory/` answer "not found" to anyone else.
- **Who is listed:** youth roster members flagged TLT, active, on an active club's roster this club year, across all clubs.
- **What she edits:** TLT year (1 to 4), position type, status and help-area tags, nothing else. The saved record hangs off
  the person, so it follows the teen into the next club year when a roster is carried forward.
- **Lists:** position types (seeded with the six NAD operational departments) and help-area tags (seeded from the TLT
  Opportunities choices) can be added, renamed and retired, never deleted.
- **Shown:** name, club, age (never a birth date), grade, and the four fields. No form answers, contact details, school
  type or church membership. The CSV has the same columns; every save, list change and download is audited with ids and
  counts only.

## Adding a new page below a section's top level

1. Give it a `BackLink` to its parent, `variant="portal"` in the club portal
   or `variant="staff"` in a staff page, with a label that names the
   destination.
2. If it can be reached from more than one place, add `from` support: the
   linking pages append `?from=<encoded path>`, and the page reads it with
   `allowedReturnTo(from, [...knownParents], defaultParent)` — an explicit
   allowlist of that page's actual parents, not `safeReturnTo` alone.
3. Reuse `primary-button`, `secondary-button`, and `text-button` — never a
   new button class.

Phone layout rules (tables as cards, 44px targets, dialogs, fixed bars) and the Playwright audit that checks them are in `docs/RESPONSIVE.md` (#447).

## Help & learning (#1077)

The sidebar ends with one pinned **Help & learning** link for every staff member, lit on `/help` and below. It opens the guide hub; guides and the glossary are also found through "Find a page or task" (the phone More sheet and System menu include that search). See `docs/HELP-AND-LEARNING.md`.

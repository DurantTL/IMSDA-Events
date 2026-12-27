# Public analytics (#111)

Anonymous, aggregate operational counts for the public site. Built so that nothing can be traced to a person.

## What is counted

One row per day, metric and dimension (`PublicMetricDaily`), incremented atomically. Most dimensions come from a fixed list; three (#1560) are short normalized text, described below.

| Metric | Dimension | Recorded by |
| --- | --- | --- |
| `EVENT_PAGE_VIEW` | event slug (public, published events only) | browser beacon |
| `REGISTRATION_START` | event slug (same rule) | browser beacon, on the individual, group and general-link registration pages, and the day pass order page while its form is shown |
| `REGISTRATION_COMPLETE` | event slug (same rule) | server, at a successful individual, group or general-link submit, or a new day pass order (placed, paid or not); a resent submission is not counted again |
| `DIRECTORY_SEARCH` | none: that a search was used, never the text (a search with no results is `SEARCH_NO_RESULTS`, below) | browser beacon |
| `DIRECTORY_FILTER` | `category`, `audience`, `location` or `date`: the filter's name, never its value | browser beacon |
| `LOGIN_SUCCESS`, `LOGIN_FAILURE` | the sign-in method: `staff-password`, `staff-mfa`, `staff-passkey`, `attendee-password`, `attendee-passkey`, `unified-password`, `unified-passkey` | server, in the sign-in routes |
| `NOT_FOUND` | first path segment if it is a known public section, else `other` | browser beacon |
| `IMAGE_ERROR` | `same-origin` or `external` | browser beacon |
| `WEB_VITAL` | `LCP\|CLS\|INP\|FCP\|TTFB` and `good\|needs-improvement\|poor`, as `NAME:rating` | browser beacon (Next's `useReportWebVitals`) |

| `REFERRER_SITE` | the referring site's host only, e.g. `example.org` | browser beacon, once per page load |
| `CAMPAIGN_VISIT` | `source / medium / campaign` from `utm_source`, `utm_medium`, `utm_campaign` (`-` for a missing part) | browser beacon, once per page load |
| `SEARCH_NO_RESULTS` | the normalized search term, when the events list showed no event | browser beacon, from `/events?q=` |

Every other dimension is checked against a fixed list on the server (`modules/public-metrics/domain.ts`); anything else is dropped. The three text metrics follow these rules instead:

- **Referring site:** sent on the landing page only, and only when the visitor allows measuring, the page is not in the staff workspace, `document.referrer` is an http(s) address on another site, and the visit is not a reload or back/forward. The browser sends the hostname only; the server lower-cases it, drops a trailing dot and a leading `www.`, and accepts only a plain hostname (letters, digits, hyphens, at least one dot, at most 100 characters). Ports, userinfo, IP addresses and `localhost` are dropped. Nothing is kept in cookies or browser storage.
- **Campaign tags:** same landing and opt-out rules, independent of the referrer, and only when `utm_source` is present. Nothing else from the query string is read. Each part is lower-cased, spaces become `-`, only `[a-z0-9._-]` and 1 to 30 characters pass. A part with an `@`, 7 or more digits, or any other character drops the whole hit.
- **Search with no results:** "no results" means the search words alone match none of the open events (all of them, whichever audience tab is chosen). A list emptied by a category, date, location or audience filter, or an events list with no open events at all, counts nothing. The term is normalized (Unicode NFKC, lower case, trimmed, spaces collapsed, only letters, digits, spaces, hyphens and apostrophes kept) and counted if it is 3 to 40 characters. A term that contained an `@` or 7 or more digits is dropped. The term is never logged. The existing `DIRECTORY_SEARCH` count (that a search was used) is unchanged.
  - **One hit per term per visit, final term only:** as the visitor types, the page only remembers the latest no-result term in memory. It is sent once, when the page is hidden or closed (`pagehide`, or `visibilitychange` to hidden) or when the visitor leaves the events list. A term replaced by a later one, or by a results state, is never sent, and the same term is not sent twice in one document. A reload or back/forward that shows the term the page loaded with sends nothing. Nothing is kept in cookies or browser storage.
  - **The minimum of 5 counts searches, not people.** Nothing identifies a visitor, so one person searching the same words in five separate visits reaches 5 on their own.
- **Abuse cap:** at most 200 different values per day and metric. A value already stored that day still counts up; a new one beyond 200 is dropped. The check is in the same SQL statement as the write; two requests at the same instant can pass it together, so the count can briefly pass 200 by a few.
- **Shown only from 5:** on the analytics page a site, tag set or search is listed only when its total in the chosen period is at least 5 (`minimumShownCount`, `applyMinimumCount`; raised from 3 by Caleb on November 15, 2026). The rest appear as one line, "Other sites, tags or searches, each fewer than 5 times: N in total", with a count and no names. The names are removed on the server and never sent to the page.
- **Deleted when rare:** a term or site seen fewer than 5 times (added up over every stored day) is deleted after 30 days. The 30-day period and the 200-a-day cap are unchanged.

A staff password sign-in that hands off to two-step verification counts nothing at the password step: it counts as worked (`staff-mfa`) only when the code is accepted, and as failed (`staff-mfa`) when the code is refused. A passkey failure counts only when the passkey itself fails verification, not for a malformed request or a server error.

Public analytics never measure the staff workspace: its page speed, missing pages and images are ignored. Signed-in page counts are separate (see the last section). Web vitals are reported once per page load by one component in the root layout.

## What is not counted

- Registrations a club makes in the club portal, and ones staff enter. No start is recorded for them (signed-in pages are not measured for the funnel), so counting only their completions would push "completed of started" above what happened. Club activity is on Club portal usage (ADR 0021), from the portal's own records.
- Anything on an event website's own address: it records no page views, visits or registration starts. Registration links there go to the main site, where a start and completion count as usual.
- Beacons from obvious crawlers and tools (`looksLikeBot`) are dropped by `/api/public-metrics`; the page counts below keep them apart as bot views.

## What is never stored or logged

IP addresses, user agents, user, account, attendee or registration ids, emails, names, filter values, full URLs, paths or query strings, cookies, session ids. The only free text kept is the three normalized values above: a referring site's host, utm campaign tags and a search that found nothing. The beacon route reads no session or cookie and logs nothing about the request; it reads the user agent once to drop obvious crawlers and keeps nothing of it. A metric that fails to save is swallowed with a warning that holds no request data, so a metric can never change a response.

## Private events

An event slug is counted only when that event is published, shown on the calendar and not archived. Otherwise the hit is dropped and `/api/public-metrics` still answers `204`, the same as for a counted hit, so the response says nothing about which events exist.

## Crawlers and the calendar

The calendar's view, month and filter links make unlimited addresses. `robots.txt` disallows `/calendar?`, those links carry `rel="nofollow"`, and a calendar page with any query is `noindex`, which only matters to crawlers that ignore `robots.txt`. A few links to calendar views from the home page are not marked; `robots.txt` covers them.

## Opting out

The beacon does nothing when `navigator.globalPrivacyControl` is true or `doNotTrack` is `"1"`. The server also skips every count, including sign-ins and completed registrations, on a request carrying `Sec-GPC: 1` or `DNT: 1`. There are no cookies, no identifiers and no third-party scripts.

## Retention

Rows are daily aggregates. The outbox sweep deletes rows older than 400 days on every run (`prunePublicMetrics`). In the same run, a referring site, campaign tag set or no-result search seen fewer than 5 times in total is deleted once its row is older than 30 days.

## Viewing

System administrators only: Public analytics (`/admin/analytics`), as tables of counts. Links at the top (the staff view strip; they keep the reader's place and any table sort) pick the period: last 30 days (the default), last 90 days or last 12 months (`?days=30|90|365`; any other value shows 30 days). Retention is 400 days, so 12 months is always available.

The page opens with an "At a glance" panel (#1961), built from the same stored daily counts (no new tracking):

- **Tiles:** event page views, registrations started, registrations completed, and completed of started. Each shows an arrow and words ("Up 12% from the previous 30 days"). A rate's change is in percentage points. A previous count of 0 gives no percent (never a made-up +100%).
- **Previous period:** the same number of days just before the chosen period. It is compared only when all of its days are still stored (inside the 400-day retention). That holds for 30 and 90 days; for 12 months the previous period is about 730 days back, so the tiles say "No comparison" instead of using a part-kept period.
- **Charts:** views, starts and completions by day (30 and 90 days) or by week (12 months; weeks end today and the oldest bucket holds the leftover day), a whole-site funnel (views, started, completed), and the top 10 events by completed registrations. Each has a text summary for screen readers and a "Show as a table" copy of its numbers; series differ by line pattern, marker or fill as well as colour. The events table also carries a small decorative bar trio per event.
- The rules (previous period, change, filling days, weekly buckets, top 10) are pure functions in `modules/public-metrics/domain.ts`; the markup is `components/analytics-charts.tsx`. Tests: `tests/public-analytics-charts-1961.test.ts`.

The Events table, "Which event pages lead to registrations" (#1560), has one row per event with the event's name, page views, registrations started, registrations completed, completed as a share of views and completed as a share of started. It is built only from the `EVENT_PAGE_VIEW`, `REGISTRATION_START` and `REGISTRATION_COMPLETE` counts above; nothing new is recorded. Rows start in order of completed registrations, then views, and every column can be sorted. The counts are separate days' totals and people can arrive by a direct link, so a rate can pass 100% (it is shown as computed, not capped). Events are counted only while they are public; a count made while an event was public stays after it is unpublished.

## Page views, broken pages and slow pages (#1560)

A second pair of tables holds page-level counts; see `docs/decisions/0020-public-analytics-privacy.md` for the reasoning. Page: `/admin/analytics/site` (system administrators, same 30 days, 90 days or 12 months choice).

- `PublicPageDaily`: one row per day, route pattern and bot flag, with views, visits (the first page of a full page load other than a reload or back/forward; not a person; some links inside the site, such as to the calendar, load a full page and count too), pages not found, server errors, timed loads in five buckets (under 0.2 s, 0.5 s, 1 s, 2 s, 2 s or more) and the last time a missing page or error was seen.
- `PublicErrorDaily`: one row per day, route pattern and error label, with a count and the last time seen.
- **Recorded by:** the page beacon (`/api/public-metrics/page`, sent from the root layout on each page shown; path only) and Next's `onRequestError` hook in `instrumentation.ts` (server errors). Both skip the staff workspace and API, and visitors who send Global Privacy Control or Do Not Track.
- **Route patterns:** `normalizePublicRoute` in `modules/public-metrics/pages-domain.ts`. An unmatched path becomes `/word/…` (plain letters only) or `other`; the signed-in club area is one bucket.
- **Bots:** `looksLikeBot`, a simple user-agent rule applied once and never stored. Bot views are only the recognised ones that run the page script (or cause a server error); a crawler that runs no script is not counted, and one that looks like an ordinary browser counts as a person.
- **Batching:** counts are tallied in memory and written together every 5 seconds (or at 200 pending rows); the request never waits on the database. The known pages, the signed-in area bucket and "other" are always counted. Only the free-form `/word/…` routes have a budget (100 a day), and at most 100 error labels a day; a new one beyond its budget is dropped, both in memory and when written. At most one write waits behind the running one.
- **Error labels:** only the error type (for example `TypeError`) plus, when present, a code from a small allowlist (a Prisma code such as `P2002`, or an operating-system code such as `ECONNRESET`). The message text is never stored.
- **Missing pages:** counted once, as not found; the view is not sent for them.
- **Retention:** 25 months, deleted in `prunePublicMetrics`. A `/word/…` route seen fewer than 5 times in total is deleted once its row is older than 30 days.

## Signed-in page use (separate from public analytics)

The rule is: measure page use, never what named people do. Page: `/admin/analytics/usage` (system administrators only; last 30 days, 90 days or 12 months).

- `InternalPageDaily`: one row per day, area (`staff` or `portal`), route pattern and role group, with views, slow loads (a full page load whose first byte took 1 second or more) and errors (the "This page couldn't load" screen was shown). No user, account, club, event, session or device id, and no address or user agent.
- **Separate beacon:** `/api/page-use`, sent only from the signed-in layouts and pages. It reads the session only to pick the role group and keeps nothing else. The public beacons above still read no session.
- **Route patterns:** the list in `modules/page-use/routes.ts`, checked against the app's pages by `tests/page-use.test.ts`. A signed-in path that matches none is `other`, shown as "Other or unknown addresses".
- **Excluded entirely:** pages mainly about health, emergencies and incidents, medical information, Sterling Volunteers, baptism follow-up, youth accounts and the youth directory, kitchen and dietary reports, the scholarship fund and the check-in book, plus the honor class rosters and the club event packets, which show dietary details (`isSensitiveRoute`). The words are matched against the page's pattern, so an event whose address contains one of them is still counted. A page where such a detail is one field among others, such as `/account/profile` or `/people/attendees`, is counted (the visit only). `/more/ledger-health` is left out because its name matches a word.
- **Folded together:** every `/admin` page and the other system-administrator-only pages are one line, "Administrator pages". Pages only a few role holders open (finance, communications, imports, team, setup and people-merging tools; Area Coordinator, instructor, exhibitor booth and visiting club pages) are one line in each area, "Pages for a few role holders" (`foldedRoute`). The individual page is never stored.
- **Role groups:** staff (every staff role, including system administrators), club and area leaders, and families and other account holders. A staff member viewing the portal, or acting as a club role, is not counted.
- **Small counts:** numbers under 5 are not shown, applied on the server. Pages no role group viewed 5 times, including never-opened ones, are listed by name as "fewer than 5 views".
- **What can still point to one person:** counts are views, not people. A shared line, or any page that in practice has one regular user, can still mostly reflect one person; this includes the "Administrator pages" line when there is one administrator. Comparing two periods can reveal a difference under 5, and the database keeps the small daily counts that the page hides.
- **Errors:** counted when the error screen is shown on a staff, account portal or signed-in event page. A failure that replaces a whole layout, or one on the check-in station, select-event or archived-events pages, is not counted.
- **Opting out:** Global Privacy Control and Do Not Track, as above. **Same origin only.** Hits are batched in memory and written every 5 seconds; the keys come from a fixed list, so memory and rows are bounded. As with the public counts, there is no per-person limit.
- **Retention:** 13 months, deleted by the outbox sweep.

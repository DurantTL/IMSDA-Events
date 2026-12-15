# 0020: Public site page analytics and privacy (#1560)

Status: accepted (Caleb approved the public-site questions on December 15, 2026).

## What is decided

Staff can see how the public site is used and where it breaks, as aggregate counts only. The page is
`/admin/analytics/site`, for the same people as `/admin/analytics` (system administrators).

- **Page views by kind of page.** The address a visitor opened is turned into a route pattern on the server, for example
  `/events/[slug]` or `/pay/[method]/[link]`. The raw address is dropped at once and never stored. Pages whose address
  holds a private code are grouped under one pattern. Signed-in club pages are one bucket, not broken down. The staff
  workspace and the API are not measured.
- **Visits, not visitors.** A visit is the first page of a page load, counted in the browser's memory only. We chose not to
  count unique visitors. Any unique count needs something that recognises a returning device (even a daily hash of the
  address and browser), and that is a stored identifier built from personal data. Visits give the same trend without it.
- **Bots counted apart.** A simple rule (no user agent, a known crawler or tool word, or the browser's automation flag)
  puts a hit in a separate bot column. The user agent is read once to apply the rule and is not kept.
- **Missing pages and server errors.** Counted per route pattern with the last time seen. A server error keeps only the
  error type, plus a short code from a small allowlist when there is one (a Prisma code such as P2002, or an operating-system
  code such as ECONNRESET). The message text is never kept, because free text cannot be reliably cleaned of names or ids.
  A missing page counts once, as not found, with no view. An address that matches no page is kept as its first word only
  when that word is plain letters, and is shown only from 5 hits; such a word seen fewer than 5 times in total is deleted
  after 30 days.
- **Slow pages.** The browser reports the time to first byte of the first page in a visit. It is counted into five time
  buckets per route pattern. Only the bucket is kept, not the time.
- **Searches with no results, referring sites and the registration funnel** already existed (#111, #1560) and are unchanged.

## What is never stored

IP addresses, user agents, cookies, session or account ids, signed-in user ids, query strings, raw addresses, link codes,
names or emails. No third-party script is used and there is no cookie, so no cookie banner is needed. A visitor who sends a
Global Privacy Control or Do Not Track signal is not counted.

## How it is written

A hit is added to a small in-memory tally and the request returns at once. The tally is written to the database in one
statement every few seconds. If a server stops first, the last few seconds of counts are lost; trends are not affected.
The known pages are always counted. Only the free-form word routes and the error labels have a per-day budget, applied both in memory and when written, and at most one write waits behind the running one.

## Retention

Page and error rows are deleted after 25 months by the same daily clean-up that already removes older counts
(`prunePublicMetrics`).

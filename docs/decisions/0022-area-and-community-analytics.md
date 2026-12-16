# 0022: Area Coordinator numbers and Community health (#1560)

Status: built. Caleb approved sections 3 and 4 of the analytics questions on December 15, 2026.

## What is decided

- Two views, both built only from information the system already stores. Nothing new is tracked, no cookie is set and no
  outside service is used.
- Every figure is a count, a rate or a number of days. No member, child, guardian or note appears, and no money or health
  figure appears. A club is named only in the Area Coordinator's own table (club name and counts).
- **Area Coordinator numbers** (`/account/area-clubs/analytics`, linked from the coordinator's Overview): what is still
  outstanding in the coordinator's own area, and how quickly follow-ups are answered.
- **Community health** (`/admin/analytics/community`, system administrators): club participation year over year.

## Who sees what

- An Area Coordinator sees only the clubs of their own ministries, read from their grant on every request. Every read
  starts from the same filter the other coordinator pages use (`areaClubWhere`), so a club outside those ministries is
  never read. Staff acting as an Area Coordinator see every ministry, as on the other coordinator pages.
- Community health is for system administrators, like the existing Public analytics page it sits beside. It shows
  conference-wide counts and names no club.

## What "area" means

In this system an Area Coordinator's area is a ministry (Pathfinder, Adventurer or both) named on their grant. The
conference record holds no other area. Community health therefore groups by ministry, and also by the church district filed
on each club's record (clubs with none are grouped as "District not set").

## Definitions

Area Coordinator numbers:

- **Monthly Records to review.** Submitted Monthly Records that still have an item with no decision, while the conference
  has item review on. This is the same list as "Records to review".
- **Master Guide approvals waiting.** Candidates the club approved that await the coordinator's approval, in clubs that use
  Master Guide tracking. Counted per club, never by person.
- **Monthly Records past their due date.** Months of the current club year past their due date (the 10th of the next month)
  with no submitted record. A draft is not submitted. Months before a new club joined are skipped.
- **How quickly answered.** For each kind, the days from when it began waiting to when it was answered, grouped by the
  month it was answered (Central time), over the last 12 months, as the median and the slowest, to a tenth of a day.
  Monthly Records: first submitted, to the first decision on any item. Master Guide: the club's approval, to the
  coordinator's approval. Both come from timestamps already stored.

Community health:

- **Clubs registered** in a club year (September to August): clubs with at least one active member on that year's roster.
  Visiting clubs of one event are left out; a club that has closed still counts for the years it was registered.
- **Members on rosters:** the total of those clubs' active roster members, with youth and adults and staff as totals. No names.
- **Event registrations:** submitted or confirmed club registrations for published club events starting in the club year,
  per club type, with how many clubs made at least one.
- **Monthly Records submitted:** submitted records out of the club months already past their due date, for registered clubs;
  "on time" means first submitted by that due date.
- **Retention:** of the clubs registered the year before, the share registered again this year; also how many clubs are new
  or returning.

## Limits

- The current club year is not finished, so its rates count only months already due.
- A rate or change is shown only when there is something to compare; otherwise the page says "No data".
- A failed read shows "unavailable", never zero.
- Times shown are in Central time and say so.
- No database change was needed.

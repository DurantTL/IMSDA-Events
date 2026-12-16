# 0021: Club portal usage numbers (#1560)

Status: Built. Approved by Caleb, Dec 15, 2026 (section 2 of the analytics questions).

## What is decided

- A staff page, Club portal usage (`/admin/analytics/clubs`), shows counts of what clubs do in the club portal.
  System administrators and Clubs Administrators may open it. It sits under Clubs, Monthly records, and is linked
  from Public analytics.
- Everything is counted from records the portal already keeps. No new table, no new column, no cookie, no outside
  tool, and no watching of individual clicks or sign-ins.
- Clubs are shown by club name only. No member, child, family or staff name, no amount of money, no health content and
  nothing a club typed is read or shown.

## What is counted

- **Active club:** a club that did at least one counted action in a month (conference Central calendar month). The
  counted actions are: a person added to the roster; a Monthly Record started or submitted; a club form submitted or
  a club-made form created; a supply order placed; a message sent to families or staff; a manual or dues charge added; a
  health record a director saved or confirmed (the fact only; a record filled in through a family link is not counted); an event registration draft saved or a registration submitted.
- **Monthly Records:** for each month of a club year, clubs that owed a record (a club that joined later owes none for
  earlier months unless it filed one), records submitted, on time and late. On time follows the existing rule: first
  submitted by the 10th of the next month, from `firstSubmittedAt` and the stored on-time points. Missing means owed,
  not submitted and past the due date; an open month shows not yet due instead.
- **Forms and orders:** forms submitted, replies families sent to club-made forms, and supply orders placed, per month,
  with how many different clubs did them.
- **Features used least:** for each part of the portal, how many clubs used it in the last 90 days, fewest first.
- **Each club:** last activity date and the parts used in the last 90 days, sortable and paged.

## What is left out, and why

- Sign-ins are not counted per club. The portal keeps no such record, and adding one would mean tracking people.
- The staff Message builder is not club use; it is a conference tool.
- Months older than 12 are not read, so a club with no activity in that time shows no last activity date.
- Roster edits to an existing entry are not counted, only people added. People added by conference staff or an import count as roster activity.

## My club view

A read-only view for a club's own director or deputy was considered and left out of this slice. It needs a new
club-portal page with its own navigation and permission checks. It can be built later on the same counting code.

## Access

The page checks Clubs administration on the server (the same check as Club summary) and redirects everyone else.

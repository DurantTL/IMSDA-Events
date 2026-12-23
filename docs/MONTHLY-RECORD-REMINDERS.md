# Monthly Record reminders (#1895)

Caleb decided on November 11, 2026 that this reminder is sent automatically, and later added a friendly one before the due date. Apart from the office's submission summary (below), every other bulk email still waits for a person.

## What goes out

- **When:** in conference (Central) time, for the month before. The record itself is due on the 10th.
  - **Before the due date:** from the 7th through the 10th, a friendly reminder that says when it is due.
  - **Overdue:** from the 11th to the end of the month, a reminder that it was due on the 10th.
  A sweep that first runs later in either window still sends that window's reminder. Turning reminders on after the 10th sends only the overdue one.
  Only the month before is ever covered, so an older month is never caught up late. Both use the same switch, recipients and rules below.
- **Who:** the director and deputy (active grant on an active, verified account, usable address, once per address) of each active Pathfinder club whose record for that month is
  never submitted. A missing record and a never-submitted draft are reminded; a record that was submitted once and then reopened to fix something (it has a first-submitted time) is not. A club created through a
  new-club application is not reminded about a month before it joined unless it already has a record for it.
- **What:** the club name, the month and a link to the club's Monthly Record page. Nothing about a child or a Pathfinder.
- **Area Coordinators:** with the overdue reminder only, one email per coordinator per month with three numbers (clubs reminded, clubs submitted, total clubs). Adventurer clubs are neither reminded nor counted, because the Monthly Record is the Pathfinder one.
  Coordinator grants have no area, so the counts cover the whole conference. Temporary acting grants (with an expiry) and disabled or unverified accounts are not emailed.
  The summary is sent once clubs were reminded for the month and the run finished with no failure.

## How it stays once-only

The scheduled outbox sweep calls `sendDueMonthlyRecordReminders` (`modules/club-reports/monthly-reminders.ts`) on every run.
A row in `MonthlyRecordReminderLog`, unique on (club, month, kind), is written in the same transaction that queues the club's emails.
A repeat or concurrent run finds the row and queues nothing; each kind has its own row, so one never holds back the other; a failure rolls both back so the next sweep retries. A club with
nobody to email is not logged, so a director added later is still reminded. Delivery uses the account email adapter, which
skips addresses that bounced or complained.

## Unsubscribe decision (Caleb, via the #915 deadline-reminder precedent)

These are essential role emails to club leaders, so announcement opt-outs do not apply. Provider bounce and complaint suppression
still does. The off control is the Clubs Administrator's switch for the club year. The email's "why you got this" line says the
person gets it as the club's director or deputy and that the conference Clubs Administrator can turn the reminders off.

## Off until first turned on

Nothing is sent by a deploy. A club year's effective state is that year's `MonthlyRecordReminderSetting` row when one exists.
With no row it is on only once reminders have been turned on for any year (any row exists; turning off needs a prior turn-on,
so this equals "ever turned on"), and otherwise off. So the first Clubs Administrator turn-on starts the reminders, "turn off
for this year" works from then on, and a new club year with no row stays on. Before the first turn-on the sweep step records
`NOT_STARTED`, the System report row reads "Off: not started yet" (informational, not a failure) and the admin section says
"Reminders are off. They haven't been turned on yet." Beside the Turn on button it says what turning on does with the real
dates: from the 7th, clubs missing last month's record are emailed on the next scheduled run; before then, nothing goes out until
the 7th.

## Clubs Administrator controls

On **Review monthly records** (`/admin/clubs/reports`), the Monthly Record reminders section shows the log (month, club, which
reminder, people emailed, time sent; no address or name) and a switch for the current club year (the button reads "Saving…", then "Saved."). The table has sortable headers (newest first) and a pager, and turns into cards on a phone. When account email isn't set up, the section says so and the System report row needs attention. Turning it off stops the whole run until it is
turned back on. Each change is audited (`MONTHLY_RECORD_REMINDER_TURNED_OFF` / `_ON`), and each club's send is audited
(`MONTHLY_RECORD_REMINDER_SENT`). The switch route is `PUT /api/admin/club-reports/monthly-reminders`; only a system
administrator or an active Clubs Administrator can use it.

## Submission summary to the office

Asked for by Caleb on December 22, 2026. When clubs submit a Monthly Record, the addresses set on **Review monthly records** get
one email each morning (the first sweep from 6:00 AM Central), only when something was submitted before 6:00 AM that day.
Each line has the club, month, on time or late, new or resubmitted and a link to the staff record page. No child or member
names. No addresses (the start) means nothing is kept or sent. A save by staff "acting as" a director counts as the club's;
staff's own edits do not. A record reopened before the summary waits until it is submitted again.

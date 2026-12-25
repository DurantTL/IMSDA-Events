# Inspection scoring (#1896)

An optional per-event tool for Spring Camporee campsite and uniform inspections. Off by default. It sits on
Camporee scoring (#1676; rule B19 in `docs/SITE-RULES.md`, inspections are B24).

## What it does

- **Switching on** (More > Inspections for staff, Club events > Inspections for an Area Coordinator) needs Camporee scoring
  on first. It makes two scored events in Camporee scoring, "Campsite inspection" and "Uniform inspection": a score for each
  club, in points, highest wins, ribbons for the first three places. They are marked by `ScoredActivity.inspectionKind`
  (`campsite` or `uniform`), so switching on again never makes a second copy. A scored event someone already made with the
  same name and settings is adopted instead of duplicated.
- **Switching off** hides the entry screen. Both scored events and every score stay, and still rank in Camporee scoring.
- **Entering scores:** pick the inspection, then type a number for each registered club and tap Save on that row. Each save
  is its own small request, so on a weak connection only that row can fail; it shows "Not saved" with a Retry button and
  keeps what was typed. Nothing large is loaded.
- **Made however it is switched on:** the two events are made by the coordinator or staff switch, the system administrator's
  module switch (and a module request approved there), the new-event features step and an event copy that carries the module
  on. If the module is on and an event is missing for any reason, opening the screen or saving a score makes it.
- **CSV import** for events that score on paper: columns `club`, `inspection` (campsite or uniform) and `score`; an optional
  `club id` or `club code` column picks the club exactly (the club's id or its organization code). Clubs match by name among the
  registered clubs, ignoring case, spacing and punctuation. The preview lists every row as matched, unknown club, more than one
  club with the name, bad inspection, bad score or duplicate. Duplicate rows (the same club and inspection twice) are not
  applied. The preview also shows the score each row replaces (new, changed or same); the scores on file are part of the digest. Applying sends the digest the preview returned; a changed file or club list asks for a new preview. Only matched rows
  are written.

## Who may do what

The same people as Camporee scoring: an active Area Coordinator (after the second sign-in step), the Clubs Administrator,
event administrators and system administrators may switch it and enter scores; staff with the registration permission enter
scores only. Everyone else is refused on the server. After results are published only the Clubs Administrator and event
administrators may correct a score, and each correction is audited (ids and numbers only), exactly as in Camporee scoring.

An Area Coordinator whose grant covers one ministry sees, scores and imports only that ministry's clubs; a grant for both
ministries, and staff, cover every registered club. In a CSV file, a row for a club outside that list is not applied, and
a name two registered clubs share needs the club id or code column even when only one of them is in the coordinator's
ministry. No club name is read while Inspections is off.

## Points

Inspection scores feed Camporee scoring (ranks, ribbons, trophy counts and the published results); they are not added to
Attendance points or the club points board. `modules/event-points` reads registrations and check-in, not scored events, and
Camporee scoring does not change club points today. Caleb to confirm.

## Where the code is

`modules/event-inspections/` (rules, CSV planning, service), `components/inspection-entry.tsx`, pages
`app/(workspace)/more/inspections` and `app/(public)/account/(portal)/area-clubs/events/[eventId]/inspections`, routes
`app/api/events/[eventId]/inspections` and `app/api/attendee/area-clubs/events/[eventId]/inspections` (each with `/import`).
Scores are written only through `enterScore` in `modules/event-scoring/service.ts`.

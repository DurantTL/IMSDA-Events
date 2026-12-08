# Requirement tracking (#1689, slice 1: honors)

An optional club tool, off by default. A director or deputy switches it on in Club settings (the switch is
audited, as `CLUB_FEATURE_ENABLED` / `CLUB_FEATURE_DISABLED`); a club that never does sees nothing new. Switching it off
hides it and keeps every tick.

## What it does

- On the club's Honors page, a member's **in-progress** honor gets a **Requirements** button. It opens that honor's
  requirements (the text imported by `npm run honors:sync`, with its credit kept on the honor's own page).
- A leader ticks a requirement with a date (today or earlier) and an optional note (300 characters, no health details).
  The signer is always the signed-in leader; it is never sent from the browser. The dialog shows the date and signer next
  to each tick and the percent complete. Unticking asks first and deletes the tick.
- When the last requirement is ticked the dialog offers **Mark honor complete** to a director or deputy; a registrar sees
  the note "A director or deputy marks the honor complete." instead. It records the honor as Completed through
  the existing `recordMemberHonorEntries` (the in-progress entry is replaced and kept in the audit record), dated the last
  tick unless the leader picks another day (a date earlier than the last tick is refused).
  It checks again inside the write's own
  transaction, under the per-person-and-honor lock, that the honor is still in progress and every requirement is still
  ticked, so a double submit or a simultaneous untick writes no second or wrong entry. A wrong entry is voided the usual way.
- No evidence uploads.

## Who

**Who ticks.** The same roles as the Honors page's edit routes (`requireHonorsEditAccess`): the club's director, deputy
and registrar, and staff acting as the club's director. Another club, an Area Coordinator, a reporter and anyone signed out
are refused.

**Who completes.** **Mark honor complete** is for a director or deputy only (and staff acting as the director): its route
uses the same gate as Void and Remove (`requireHonorsVoidAccess`, the `manageTeam` capability). A registrar gets the usual
403 there, and the dialog does not offer the button (the page passes `canSignOff`, as it passes `canVoid`).

**No own-requirement rule.** There is no rule against a leader signing off their own or their own child's requirement
(decided by Caleb, December 2026). The signer of each tick is still recorded: always the signed-in leader, never sent
from the browser. The direct path (the record-honor form and bulk entry) is likewise unchanged.

**Earlier wording.** Ticks remember which version of the requirements they were made against. If staff replace an honor's
requirement text (for example a CSV import that replaces the set), older ticks are shown as "ticked under earlier
wording" but are not counted, and "Mark honor complete" is not offered until the leader ticks them again (a new tick
replaces the old one). Requirements are matched by number, so this stops old ticks silently landing on new numbering.

**One club.** A tick belongs to the club that made it. A member who moves to another club starts at 0% there; the old
club's ticks stay with that club.

## Data

`RequirementProgress` (migration `20270201600000_requirement_progress`, additive): one row per
(club, person, `kind`, `subjectId`, `requirementKey`), with the date, the note, the version of the requirement text it was
ticked against, and the signer. The record follows the durable `Person`. `kind` is `HONOR` today; `CLASS` and a class
level as `subjectId` are meant for class requirements later (the key is `section#number` when a requirement has a
section), so that slice needs no table change. Audit entries (`REQUIREMENT_TICKED`, `REQUIREMENT_UNTICKED`) carry ids and
the requirement key only, never a name or a note.

## Code

`modules/requirement-progress/` (rules, repository, routes' error mapping), routes under
`app/api/attendee/clubs/[organizationId]/roster/[memberId]/honor-requirements/[honorId]`, and
`components/honor-requirement-progress.tsx`. Tests: `tests/requirement-progress-1689-*.test.ts`.

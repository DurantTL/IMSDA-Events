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
- When the last requirement is ticked the dialog offers **Mark honor complete**. It records the honor as Completed through
  the existing `recordMemberHonorEntries` (the in-progress entry is replaced and kept in the audit record), dated the last
  tick unless the leader picks another day. A wrong entry is voided the usual way.
- No evidence uploads.

## Who

The same roles as the Honors page's edit routes (`requireHonorsEditAccess`): the club's director, deputy and registrar, and
staff acting as the club's director. Another club, an Area Coordinator, a reporter and anyone signed out are refused.

**Not your own, not your child's.** A signer is refused for a member who is themselves (the member's person is the
signer's linked person, or one of the member's own emails is the signer's), or their child (a youth or under-age member
who shares a household with the signer's person, or whose parent or guardian contact email on the roster is the signer's).
This checks links and emails the system holds; it can't know about a relationship nobody recorded.

## Data

`RequirementProgress` (migration `20270201600000_requirement_progress`, additive): one row per
(club, person, `kind`, `subjectId`, `requirementKey`), with the date, the note, the version of the requirement text it was
ticked against, and the signer. The record follows the durable `Person`. `kind` is `HONOR` today; `CLASS` and a class
level as `subjectId` are meant for class requirements later (the key is `section#number` when a requirement has a
section), so that slice needs no table change. Audit entries (`REQUIREMENT_TICKED`, `REQUIREMENT_UNTICKED`) carry ids and
the requirement key only, never a name or a note.

## Code

`modules/requirement-progress/` (rules, repository, routes' error mapping), routes under
`app/api/attendee/clubs/[organizationId]/roster/[memberId]/honors/[honorId]/requirements`, and
`components/honor-requirement-progress.tsx`. Tests: `tests/requirement-progress-1689-*.test.ts`.

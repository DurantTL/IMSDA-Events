# Attendee networking and meeting requests (#87)

An optional event module, "Attendee networking". It is off until a system administrator turns it on for an event.
While it is off, its pages and routes are unavailable, except that a person can still leave (**Networking** in their
account), which removes their profile, and staff can still read and act on reports already made. Networking also closes
when the event ends: no joining, searching or meeting requests after that.

## Who may take part

Adults only, decided by `modules/event-adults/` (the same rule as exhibitor lead capture, `EXHIBITOR-LEADS.md`): the
signed-in person is themselves registered for the event and shows as 18 or older, with nothing showing younger (the
matching and age details are in that document). It is
checked on every read and write and for every person listed, so a corrected age or a cancelled registration takes them
out of view. They must also have opted in. The **Networking** tab shows to someone with a profile, or registered at an
upcoming event that has the tool on; the page itself applies the age rule.

## What others see

Display name, short headline, interest words and church, as typed. Never email, phone, room or registration. The one
photo exception: someone who chose "Show my photo to others in event communities and club groups" on their profile has it
beside their name on the community's "Who is coming" card (docs/PROFILE-PHOTOS.md); the networking page shows no photos.
Only other opted-in adults at the same event see it. There are no suggestions and no messages.

## Meetings

- A request is a time during the event (event time zone), a length (15 to 60 minutes) and a meeting spot staff listed.
- A time that overlaps an accepted meeting of either person, at any event, is refused; this is checked again on
  accepting, under a database lock for both people.
- One request may wait per pair; at most 10 waiting requests per person and 3 requests to the same person per event.
- There are no personal agenda items with times elsewhere in the app (seminar assignments and honor sessions carry no
  times), so only accepted meetings are checked. Accepted meetings show on the event page. No emails are sent.

## Safety

- **Block:** kept even if the event is later deleted. The two no longer see each other at any event and their meetings are cancelled. The other person is not
  told why: anyone who drops out of view reads the same way. There is no unblock screen yet.
- **Report:** goes to the event's administrators with both display names and the reporter's words. Anyone who joined the
  event can report, also after either person left or was blocked, or the event ended (past meetings offer it), and gets
  the same answer. Staff can mark it handled or remove the reported person: every account of theirs, text deleted,
  meetings cancelled, cannot rejoin that event.
- **Leave:** deletes the profile text and cancels meetings. A blank row stays so a report can still be made and acted on.
  Each meeting record keeps the two display names as they were when it was asked, and a report keeps them too.
- Anonymizing a person removes their profile, cancels their meetings and clears their name from meetings and names and
  words on reports involving them. Blocks stay. It covers their merged records, the accounts linked to them, and an
  unlinked account only when both its email and name match.

## Counts on the staff page

| Count | Definition |
| --- | --- |
| Profiles | Profiles at this event now, not counting staff-removed ones. Someone whose eligibility has since changed still counts until they leave. |
| Meeting requests | Every meeting request ever sent at this event, whatever happened to it. |
| Accepted meetings | Requests whose status is now Confirmed (accepted). A later cancellation takes it out. It does not say the meeting happened. |

## Retention

Deleted automatically (owner decision, 2026-12-22). "After the event" counts from the event's end. An event with no
chosen end time, or with a location whose last day is later, ends at the end of that local day; networking closes then
too. A card, request, profile or removal mark must also be that old itself (a card by when it was last agreed to), and
nothing of an event goes within 7 days of staff changing its dates, so a wrong date can be put right. Changing only a
location's dates does not start those 7 days.

| What | Deleted |
| --- | --- |
| Profiles and meeting requests, with the names on them and staff-removal marks | 30 days after the event ends |
| Safety reports, open ones too | 1 year after the later of the event's end and the day of the report |
| Blocks | When the account is deleted |

A report about or by a person, or at an event, under an active retention hold is kept until the hold is lifted. After 30
days nobody can report from the event and staff have nothing left to remove. The staff counts go to zero with the records.

The scheduled outbox sweep (`POST /api/internal/outbox/sweep`, run every few minutes by the `outbox-sweeper` container,
`docs/DEPLOY-DOCKER.md`) does this with the module on or off, in batches, logging and auditing counts only. Its result is
on the **retention clean-ups** row of the System report. Nothing new needs setting up. Database backups keep their own
schedule.

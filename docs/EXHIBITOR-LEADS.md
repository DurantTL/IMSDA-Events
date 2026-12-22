# Exhibitor lead capture (#87)

An optional event module, "Exhibitor lead capture". It is off until a system administrator turns it on for an event.
While it is off, its pages and routes are unavailable, except that an attendee can still see and take back their
own shared cards (**Shared contacts**).

## How it works

1. An event administrator or system administrator adds exhibitors under **Exhibitors**, lists the account emails that
   may see each exhibitor's leads, and prints the booth sign (a QR code holding a private link).
2. An attendee scans it, signs in, sees exactly what would be shared, and chooses. Nobody scans attendees.
3. An exhibitor contact signs in to their attendee account and opens **Booth leads**.

## What is shared

- Always: name and email, from the attendee account.
- Only if the person ticks them: a phone number and a church name, as typed on that screen.
- Nothing else from the registration.

## Who sees it

- The exhibitor's listed contacts see that exhibitor's cards, their own follow-up status and note, and a CSV.
- Staff see how many people shared with each exhibitor, not who. An event administrator does choose the contact
  emails, so whoever they list can see the cards.

## Who may share

Adults only, checked on the server when sharing. The account must match an attendee on a submitted, confirmed or
waitlisted registration for the event:

- an account linked to a person matches only that person (and records merged with it);
- an account with no link matches a person with the account's verified email **and** the account's first and last name.

Being the family's registration contact is not enough. At least one of the birth date, stated age or attendee type must
show 18 or older at the event's start and none may show younger; a known birth date must also be 18 today. Unknown is
refused. An attendee place that staff substituted to another person cannot show anyone an adult (a minor signal on it
still refuses). The rule is
`modules/event-adults/`, shared with networking.

## Changing an exhibitor

An exhibitor's name can't change once someone's card is shared with it. Contact changes are audited by record, without
addresses, and note when staff added their own.

## Copied events

A copy of an event starts with this tool (and networking) off.

## Taking it back

The attendee can stop sharing at any time (booth page or **Shared contacts**). The exhibitor no longer sees the card,
and the stored values and the exhibitor's note are cleared. Anonymizing a person does the same and removes their email from exhibitor contacts (not an address another person signs
in with). It covers their merged records, the accounts linked to them, and an unlinked account only when both its email
and name match. A CSV already
downloaded cannot be recalled.

## Retention

How long cards are kept has not been decided.

## How long it is kept

Shared cards, with the follow-up note and status, are deleted 90 days after the event ends (owner decision,
2026-12-22). The booth link stops taking cards then, and the staff page's share count drops to zero. A CSV an exhibitor
already downloaded is theirs. The scheduled outbox sweep does the deleting, module on or off, and records counts only
(see "Retention" in `NETWORKING.md`).

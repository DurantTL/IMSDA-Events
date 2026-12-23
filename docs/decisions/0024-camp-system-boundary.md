# 0024: The camp system is separate, joined by a sign-in system and by transfers

Status: accepted (owner decision, December 23, 2026). The owner set the direction on December 22, 2026, and on
December 23 accepted the eight items under "What the owner accepted" as written. Nothing here is built, and this record
changes no other record. The form a parent carries, in item 2, still needs an addendum to ADR 0005 before anything is
built.

## What the owner decided (December 22, 2026)

- **Summer camp gets its own system.** The Camp Heritage camp system has its own code and its own database. It is not a
  module of IMSDA Events and does not share this database. Its plans are kept outside this repository.
- **Connected but different.** Information moves between the two systems by a transfer for each thing, such as from summer
  camp to a club. Nothing is stored once for both.
- **One sign-in, from a system of its own.** A small sign-in system serves IMSDA Events, the camp system and the phone app.
  The owner raised it and asked for it to be the plan if it helps tie everything together. It was recommended, and its
  details are in item 3 below.
- **Brand.** IMAdventist is the brand, with Camp, Events and Clubs as the areas under it. Camp Heritage keeps its own brand
  on the camp system's website, emails and notifications.

## What does not change

- **Events and clubs stay here, together** (ADR 0002). An event that IMSDA Events runs at Camp Heritage is still this
  application's event, with its own registrations, lodging and check-in, and the event medical workspace that ADR 0002
  describes.
- **The health rule** (ADR 0005). Each club keeps its own health record, nothing carries over by itself, and each event
  attended gets its own sealed copy.
- **The outside API** (ADR 0010, `docs/EXTERNAL-API.md`). It carries no health information. No partner, the camp system
  included, gets a wider key than one partner, one event and one action.
- **One account and one sign-in per person** (ADR 0013). The sign-in system has to keep that promise.
- **UltraCamp work stays deferred** (ADR 0002, #71).

## What the owner accepted (December 23, 2026)

1. **Three rules for every transfer.** A person starts it. The receiving side reviews it before it joins the record, and
   nothing is overwritten. Each side keeps a dated line of what kind of thing moved and who sent it, with no health detail.
2. **Health information never moves system to system.** IMSDA Events sends none to the camp system and takes none from it.
   A parent may carry their own child's health form from their camp account into a club's health form. They see what will
   be sent, which is only what that club asks, and they submit it as their own entry. This needs an addendum to ADR 0005,
   approved by the two people who approved that rule, before anything is built.
3. **The sign-in system stays small.** It holds accounts, the ways to sign in and the second step. It holds no roles, clubs,
   children or health information. IMSDA Events keeps its own sessions, roles and grants. It accepts the sign-in system
   first as one more way to sign in, the way it accepts Google sign-in today. Making it the main sign-in is a later
   decision, with its own record and its own plan for moving accounts.
4. **Short answers, when the person asks.** An adult's Sterling Volunteers status reaches the camp system only when that
   adult asks for it to be shared: current or not, and until when, never the report. A teen's TLT (Teen Leadership
   Training) status reaches it only when the teen's parent asks.
5. **Camp keeps the calendar of its own cabins and sites.** An event at Camp Heritage asks the camp office for them. IMSDA
   Events still assigns people to rooms for its own event.
6. **Calendars share public dates by feed,** in both directions.
7. **Camp staff chat groups** take their members from a staff list that the camp director sends.
8. **Nothing else moves.** Behavior notes, the camp nurse log, money and photos stay where they are kept.

## What IMSDA Events would need

None of this is built or scheduled by this record.

- A way to accept the sign-in system as one more way to sign in.
- The club health form accepting a form the parent sends, after the ADR 0005 addendum.
- An answer on Sterling Volunteers status and TLT status, when the person asks for it to be shared.
- No second site inside this application. The camp site is the camp system's own.

## Limits, stated honestly

- **Two places will hold children's health information.** Each needs its own written rule, key, backups and access log.
- **A change in one place is not in the other** until the parent sends it. Each camp week and each club year starts with
  the parent confirming the form.
- **The sign-in system becomes the way into both.** While it is unavailable, nobody new signs in. Moving today's accounts
  to it is the risky step, and it needs its own rehearsed plan.
- **The camp system builds its own versions** of things this application already has.

## Not decided here

- The sign-in system's address, and whether it is built from this application's sign-in parts or run as a ready-made
  server.
- Whether events and clubs ever become separate systems. It is not proposed, and ADR 0002 stands.
- The wording of the ADR 0005 addendum.

## What would reopen this

- Moving camp into this application, or keeping one stored health record for both systems.
- Giving the camp system a wider connection than a partner has, such as health or contact details over the outside API.

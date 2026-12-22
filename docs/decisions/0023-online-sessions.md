# 0023: Online sessions are links, not streaming (#86)

Status: built. First release of the online and hybrid events epic, approved by the owner. The epic stays open.

## What is decided

- **Links only.** IMSDA Events stores a join link, a host link and a recording link that staff paste from their own meeting
  provider. It hosts no video and holds no provider account or credential. There are no provider APIs, embeds, chat, polls,
  participant imports, emails, calendar files, capacity or sign-up, pricing or attendee types.
- **Its own small record.** `OnlineSession` and `OnlineEventSettings` belong to the event. They are not `HonorSession`:
  honor sessions drive seats and enrollments, and reusing them would tie joining a call to honors rules.
- **An optional per-event module** (`online-sessions`), off by default. A system administrator turns it on; an event
  administrator can ask for it. Off hides every surface and refuses every join, and keeps the data. Copying an event never
  copies sessions or links.
- **Sealed, write-only links.** Each kind is sealed with the personal-data key under its own purpose and registered for key
  rotation. Screens show the host name only. Event setup staff can show one saved link at a time; that request is audited
  (the event, session and kind, never the link). The host link may not equal the join or recording link.
- **Who may open a link**, checked again on every click: the module is on and the event is published and not archived; the
  session belongs to the registration's event; the caller holds the registration (its private link, or a signed-in attendee
  who owns it, past the second sign-in step; staff acting as an attendee are refused); the registration is Submitted or
  Confirmed; the time is inside the join window or the recording's availability; that link is saved.
- **Why "active" and not "Confirmed".** Submitted and Confirmed are the statuses that already hold a place (and get
  attendee passes). Requiring Confirmed would shut out people whom the event counts as registered. There is no payment
  check, as for passes.
- **Youth events** (club events, or events that check adults' backgrounds) take no recording links and serve none.
- **No attendance record**, click counter or audit row for attendee clicks.

## Limits, stated honestly

A link that someone has opened can be copied and forwarded: the provider cannot know who holds it. The provider's waiting
room is the second lock, and a leaked link must be reset at the provider. Deleting recording files at the provider, and
their retention there, is the event owner's job; removing the link here removes only the link.

## What would reopen this

A provider integration (creating meetings, personalized or expiring links), attendance or completion credit for online
participants, hosting or embedding video, live chat or Q&A, separate online registration or pricing, or recordings of youth
sessions.

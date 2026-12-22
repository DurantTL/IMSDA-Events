# Online sessions

An optional per-event tool for online and hybrid events (#86). Design and limits:
[ADR 0023](decisions/0023-online-sessions.md).

## Set up

1. A system administrator turns **Online sessions** on in Event features. An event administrator can ask for it.
2. Open **Online sessions** (`/more/online-sessions`, event setup permission). Choose how people attend and write what to do
   if the online session fails. Don't put a link or password in that text; registered attendees can read it at any time.
3. Add each session: title, start and end in the event's time zone, how early joining opens and how late it closes
   (30 minutes each by default), and the join link. Add the host link for staff and, on adult events, a recording link with
   the last day it is offered.
4. In your meeting provider: turn the waiting room on, start attendees with cameras and microphones off, turn private chat
   off, hide participant names, and turn automatic recording off.

Attendees with a Submitted or Confirmed registration join from their registration page or their event page. The public
event page shows only the format, titles and times.

## If the provider fails

Update the text under "If the online session fails" (a phone number, a new time). If you move to another meeting, replace
the join link in the session; attendees get the new one on their next click.

## If a link leaks

1. Reset or end the meeting at the provider first. A link already opened stays valid there until you do.
2. On Online sessions, choose **Edit session**, then **Replace join link** (or host link) and paste the new one.
3. Keep the waiting room on and admit only people you expect.

## Recordings

A recording is offered to registered attendees from the end of the session through the last day you choose. Deleting the
file at the provider is yours to do; removing the link here does not delete it. Club events and events that check adults'
backgrounds don't offer recordings.

## Data key

Links are sealed with the personal-data key. While that key is unavailable, saving or showing a link and joining say the
link is temporarily unavailable; the pages still load.

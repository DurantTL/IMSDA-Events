# Club group chat

Standing groups for club leaders and staff, with chat in the browser. They replace a club ministry messaging group.
Event attendee groups (`modules/attendee-groups`) and the event community (`modules/community`) are separate things.

**Off by default.** A system administrator turns it on under Platform settings. While off, no page, link or API works
(other than the switch itself). Code: `modules/club-chat/`.

## Who may use it

These are the rules for adults. Teens have their own, further down.

Checked on the server on every read and write, never cached. All of these must hold:

- **A verified, active account** that is not a youth account (see Teens for the one exception).
- **Adult.** Refused if anything the system holds shows under 18: a roster birth date or reported age, a parent
  signup birth date, a current or previous year youth roster row with no birth date, a screening list birth date, a
  registration age or birth date answer, or the youth roster match. A birth date that cannot be read counts as under 18.
- **A club role in the group's ministry** (each group is Pathfinder, the default, or Adventurer). Any one of: a
  director, deputy, registrar or reporter grant on an active conference club of that ministry; an active `STAFF` or
  `ADULT` roster row this club year in such a club; a current Area Coordinator grant for that ministry; or, for either
  ministry, conference club staff (system administrator, Clubs Administrator or Youth Admin) whose active staff account
  is linked to the attendee account. Visiting clubs do not count.
- **Passing screening:** a current Sterling Volunteers record with no lapsed screening or child-protection training
  item. Pass or fail only; no dates or notes are shown. No record is a fail.
- **Approval:** a Clubs Administrator or system administrator added the account to the group.
- **The agreement:** the current version of the usage agreement is accepted before anything is read or posted. Leaving
  and deleting your own message never wait on it.

**The person record.** When adding a member, staff choose which person record the account holder is, and the account's
email at that moment is stored with the membership. All of this is judged again on every request:

- **The email is unchanged.** A different account email ends access until staff add the member again.
- **The record is tied to the account.** With a person link, the record must be that person or one merged with them.
  Without a link, it must have the current email address (on the person or as the member's own roster contact) or be on
  a current roster of a club the account holds a role in. A matching name is never enough.
- **The name matches.** The account's first and last name must be the record's name, so a nickname has to be corrected
  on one of them before staff can add the member.
- **No other account** is linked to the record or to anyone merged with it.
- **Screening passes on that record.** A screening list row joined to a person by name alone does not count as a pass.

Reasons to refuse are read more widely than reasons to allow: the chosen record, the linked record, people and roster
rows at the current address (compared ignoring "+tag" and Gmail dots) under any name the account has had, even where the
address is also a parent's, roster rows giving it as the member's own, roster rows listing it as a parent's under a name the account has had, and everyone merged with any of these. Earlier
email addresses are not recorded, so records held only under one are not read.

## Asking to join, and appeals

A signed-in adult with a club role (no youth account, nothing on file showing under 18) sees the name and description
of open groups of their ministry, accepts the agreement and sends a request. Screening and the record are not judged
yet, and nothing else is collected. Staff review the request in a queue: approving is the same record pick and checks
as adding a member; declining closes it.

Someone declined or removed is told so on their Groups page, with the appeal text. They cannot ask again for that
group; staff can still add them. Nothing is told to anyone shown under 18. The group is named only to someone who still
has a club role in its ministry; anyone else sees a general notice.

## Who does what

- **Conference staff** (Clubs Administrator or system administrator): create, edit, close and reopen groups, add and
  remove members, decline requests, choose group admins, handle reports, hide messages, and edit the agreement and
  appeal text. New agreement wording makes a new version that every member must accept again. There is no self-serve
  group creation.
- **Group admins:** pin messages, turn announcements only on or off, and post when it is on.
- **Members:** send text, quote a reply, react, mute, leave, report, and delete their own messages.

Staff read a message only when a member has reported it.

## Notifications

**Off by default**, with its own switch under Platform settings next to club groups. Nothing shows or sends unless both
are on. The key pair used to send is made the first time it is turned on and kept sealed; no server setting is needed.

- A member turns notifications on for each device on the Groups page. The browser asks for permission only then. On an
  iPhone or iPad the site must first be added to the Home Screen.
- For each group: all messages, only messages from group admins (the default), or off. A muted group sends nothing.
- A notification says only that there is something new in a club group, and opens that group. It never carries the
  words, a name or anything about a person. The author gets none.
- Who gets one is checked again for every message, with the same rules as reading the group. At most one every five
  minutes for each member and group.
- A device gets them only while the sign-in that set it up is good. Signing out stops them at once; the stored device
  is deleted the next time a notification would have gone to it. A week away or an expired sign-in pauses them until the
  person signs in and opens a club group page again.
- Only Apple, Google, Mozilla and Microsoft push services are accepted, up to ten devices for each account.

## Data kept

| Data | Kept |
| --- | --- |
| Messages | Up to one year. An author's delete erases the message text at once, unless a report about it is open (below). |
| Reported then deleted | Gone for members at once. The text is kept for staff, marked as deleted by the author, until the last open report is closed, then erased. |
| Hidden messages | Hidden from members; the text stays until the author deletes it or it is a year old. |
| Reactions | With the message; removed when the author deletes it. |
| Reports | The reason and the reporter's note, with the message, up to one year. An open report holds its message past a year; both are erased when the last one is closed. |
| Parent permission | On the youth account: when it was given and withdrawn and which wording version; each change is in the audit log. |
| Memberships | Kept after removal or leaving, for the record, with the id of the chosen person record and the account email at approval. |
| Join requests | The group, the account, the status, and who decided and when. |
| Agreement | Each saved version, and which account accepted which version and when. |
| Devices for notifications | The browser's push address and keys, with the account and sign-in. Removed when turned off, at the first notification after signing out, when refused by the push service, on leaving the last group, or with the account or personal-data removal. |
| Audit log | Staff actions and leaving a group, by id. Never message text. |

Deleting an attendee account removes its memberships, requests, acceptances, messages, reactions and reports. Backups hold messages as they
were when taken and age out on the normal backup schedule.

Messages older than one year, with their reports and reactions, are erased by the scheduled sweep, whether or not club groups are
on, except those with an open report. Only counts are recorded.

## The group's written policy

| Policy line | How the app meets it |
| --- | --- |
| Membership is for active members or leaders in the conference's Pathfinder clubs. | Adults: a current club role in the group's ministry, plus adult, record and name checks. Teens: a current place on a roster of that ministry. Both on every request. |
| Stay current on Sterling Volunteers child protection training and screening. | Adults need a current passing record on every request. Youth need none. |
| Communicate in a way that follows God's laws and civil law. | Each member accepts the agreement (teens a youth wording); members report messages, staff hide them or remove members, and reported words are kept until the report is closed. |
| No contact with minors without their director, or with fewer than three in the thread. | While a group has a member under 18, nobody can post or add a reaction unless at least three members can use it (eligible and agreement accepted), at least one of them an adult. There are no private messages. |
| Membership is requested; the conference approves, and may deny or revoke at any time. | Request, approval queue, decline and remove. Access ends on the next request. |
| Written appeals go to the conference coordinator or the Youth Director. | Declined and removed adults see the appeal text, which staff can edit. Teens are not told of decisions on the page. The app does not take the appeal. |

## Teens (13 to 17)

**Off by default**, with its own switch under Platform settings. It works only while club groups and youth accounts are
also on. With it off, nothing changes and youth accounts are refused. Code: `modules/club-chat/teens.ts`.

**The parent wording below needs a legal check before the switch is turned on.**

Who may take part, checked on every request. Anything unknown or conflicting refuses:

- A youth account that is verified, approved by the parent, not declined and not switched off.
- Age 13 to 17 by the account's own birth date. Any other birth date or age on file for the same person (roster, parent sign-up,
  screening list, registrations) must agree, and any reported age under 13 refuses.
- On the current club year's roster of an active club of the group's ministry (any roster role; TLT is not required). Youth accounts themselves are for Pathfinders and TLTs; approving one is not permission for chat.
- The person record is not tied to another account.
- The parent has separately given permission for club chat, in the current wording, since the current approval.
- The group has **Teens may join** turned on (staff set it per group; off by default).

A youth account never gets an adult role: no group admin, no pin, no announcements-only posting and no staff powers. Turning
**Teens may join** off takes the teens out of that group and drops their requests.

**Group rules.** These apply while teens are switched on. While a group has a member under 18, adults see that it includes
members under 18 and that parents can read it, and posting and reacting wait until at least three members can use it, at
least one of them an adult. A director alone with a teen is not enough, and teens alone are not. There are no private
messages. With the switch off, teens do not count and adults post as usual.

Each message records, when it is posted, whether the group was showing that it includes members under 18. A teen reads a
group (messages, pins, quoted replies, previews and alerts) only from the first time they joined it, and only messages
posted with that notice. Their parent reads the same messages, and being added again does not move the starting point. So
words posted while teens were switched off, youth accounts were off or **Teens may join** was off never reach them.

**Parent permission.** The teen presses **Email my parent** on their Groups page, which shows no group names until the parent
agrees. The parent gets a new private link (earlier links stop working) to the same page as the account approval, ticks the
box and allows club chat. The wording (version 1):

> I am this child's parent or guardian, and I give permission for my child to use club group chat.
> Club groups are written conversations for club members and leaders in the conference's club ministries. Other members,
> including adults and teens, and the parents of members under 18 can see my child's name and messages. My child sees the
> messages sent to the whole group.
> I can read the groups my child is in from this private link. I cannot post there.
> Messages are kept for up to one year. Conference staff read a message when someone reports it.
> I can withdraw this permission here at any time. My child is then out of the groups at once. Messages already sent stay
> in the groups for up to one year.

**Withdraw** takes the teen out of every group, drops waiting requests and notification devices, and ends access at once. It
works even while club groups or youth accounts are switched off. After new permission, staff approve the teen for a group
again; the same happens when a permission lapses (new wording or a new account approval) and is given again. A teen with a
lapsed permission is offered **Email my parent**.

**Sending the link again.** A teen with permission can also email their parent the link. The last delivered link keeps working
until the new email has been sent. Changing the parent address, or asking the parent to approve the account again, ends every
earlier link at once.

**Parent read-along.** On the same page, a parent with permission given can read, never post in, the groups the teen is in,
with the same messages the teen can read (deleted and removed messages show no words). The pages are not cached or indexed and
send no referrer. It ends when permission is withdrawn, the account is switched off, the link is replaced, the teen turns 18
or the teen switch is turned off (a permission on file can still be withdrawn).

The youth wording of the agreement is fixed in the code (`YOUTH_AGREEMENT`, version 1) and also needs review. The adult
agreement still says the groups are for adults: edit it before turning teens on.

**Not built:** quiet hours, holding a reported message from view before review, and a way for staff to edit the youth or
parent wording.

## Search

A box above the conversation finds messages of that group by the words in them (any length, newest first, twenty at a
time, rate limited). While results are open, each refresh drops any that were deleted or removed
since. It reads only what the message list shows the same member with its words: membership,
eligibility and the agreement as above, never a deleted or removed message, and a teen only from their first join and only
messages posted with the under-18 notice. Results show the author, time and words; they do not jump to the message. The
parents' read-only page has no search. Typed words are not kept in the page address.

## Photos

A member who has turned on "Show my photo to others in event communities and club groups" on their profile (off by
default) has their photo beside their messages; everyone else has initials. Youth accounts, and anyone a roster or a
registration shows as under 18, never show a photo and are not offered the choice. Teens in the group see adults' photos; the parents' page shows initials. The picture loads through a
message the viewer can read, is checked every time and is not cached. To have a photo removed, report the message; a
system administrator removes it under Staff and access (the person's "Registration account photo"), which also turns the
choice off.

## Not included

Files, sharing pictures, voice, email notifications, live connections (the page asks again every few seconds),
editing a sent message, and groups created by members.

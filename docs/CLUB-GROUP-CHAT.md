# Club group chat (adults only)

Standing groups for club leaders and staff, with chat in the browser. They replace a club ministry messaging group.
Event attendee groups (`modules/attendee-groups`) and the event community (`modules/community`) are separate things.

**Off by default.** A system administrator turns it on under Platform settings. While off, no page, link or API works
(other than the switch itself). Code: `modules/club-chat/`.

## Who may use it

Checked on the server on every read and write, never cached. All of these must hold:

- **A verified, active account** that is not a youth account.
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
| Messages | With the group. An author's delete erases the message text at once; no copy is kept. |
| Hidden messages | Hidden from members; the text stays until the author deletes it. |
| Reactions | With the message; removed when the author deletes it. |
| Reports | The reason and the reporter's note, with the message. |
| Memberships | Kept after removal or leaving, for the record, with the id of the chosen person record and the account email at approval. |
| Join requests | The group, the account, the status, and who decided and when. |
| Agreement | Each saved version, and which account accepted which version and when. |
| Devices for notifications | The browser's push address and keys, with the account and sign-in. Removed when turned off, at the first notification after signing out, when refused by the push service, on leaving the last group, or with the account or personal-data removal. |
| Audit log | Staff actions and leaving a group, by id. Never message text. |

Deleting an attendee account removes its memberships, requests, acceptances, messages, reactions and reports. Backups hold messages as they
were when taken and age out on the normal backup schedule.

**Not yet decided:** there is no automatic age limit on messages.

## The group's written policy

| Policy line | How the app meets it |
| --- | --- |
| Membership is for active members or leaders in the conference's Pathfinder clubs. | A current club role in the group's ministry, plus adult, record and name checks, on every request. |
| Stay current on Sterling Volunteers child protection training and screening. | A current passing Sterling Volunteers record is required on every request. |
| Communicate in a way that follows God's laws and civil law. | In the agreement each member accepts; members report messages and staff hide them or remove members. |
| No contact with minors without their director, or with fewer than three in the thread. | Minors cannot be in a group. The line stays in the agreement for contact outside what the app controls. |
| Membership is requested; the conference approves, and may deny or revoke at any time. | Request, approval queue, decline and remove. Access ends on the next request. |
| Written appeals go to the conference coordinator or the Youth Director. | Declined and removed people see the appeal text, which staff can edit. The app does not take the appeal. |

## Not built yet: members under 18

Nobody under 18 can use club groups. If that changes, the rules to build first:

- Ages 13 and up only.
- A director is included, or there are at least three people, in any thread.
- No one-to-one conversations.
- Parents can read.
- Youth are not required to hold screening.

Open questions: how many adults each group needs; the parent permission wording and how it is given; quiet hours;
whether a reported message is held from view until reviewed; who reviews reports.

## Not included

Files, photos, voice, email notifications, live connections (the page asks again every few seconds),
editing a sent message, and groups created by members.

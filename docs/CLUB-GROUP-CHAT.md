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
- **An active club role:** a director, deputy, registrar or reporter grant on an active conference club, or an active
  `STAFF` roster row this club year. Visiting clubs, `ADULT` roster rows and Area Coordinators do not count by itself.
- **Passing screening:** a current Sterling Volunteers record with no lapsed screening or child-protection training
  item. Pass or fail only; no dates or notes are shown. No record is a fail.
- **Approval:** a Clubs Administrator or system administrator added the account to the group.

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

## Who does what

- **Conference staff** (Clubs Administrator or system administrator): create, edit, close and reopen groups, add and
  remove members, choose group admins, handle reports and hide messages. There is no self-serve group creation.
- **Group admins:** pin messages, turn announcements only on or off, and post when it is on.
- **Members:** send text, quote a reply, react, mute, leave, report, and delete their own messages.

Staff read a message only when a member has reported it.

## Data kept

| Data | Kept |
| --- | --- |
| Messages | With the group. An author's delete erases the message text at once; no copy is kept. |
| Hidden messages | Hidden from members; the text stays until the author deletes it. |
| Reactions | With the message; removed when the author deletes it. |
| Reports | The reason and the reporter's note, with the message. |
| Memberships | Kept after removal or leaving, for the record, with the id of the chosen person record and the account email at approval. |
| Audit log | Staff actions and leaving a group, by id. Never message text. |

Deleting an attendee account removes its memberships, messages, reactions and reports. Backups hold messages as they
were when taken and age out on the normal backup schedule.

**Not yet decided:** there is no automatic age limit on messages.

## Not included

Files, photos, voice, push or email notifications, live connections (the page asks again every few seconds),
editing a sent message, and groups created by members.

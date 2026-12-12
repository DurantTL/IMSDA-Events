# Messages from the youth director to families (#1685)

The Youth directory (`/admin/youth`) has a "Message families" panel. Rules: `docs/SITE-RULES.md` A13.

## The switch

Messaging is OFF unless the environment setting `YOUTH_DIRECTOR_MESSAGING` is exactly `on` (unset or any other value is off).
It is read in one place, `youthDirectorMessagingEnabled` in `modules/youth-directory/messages-domain.ts`.

- Off: the panel says "Messaging to families is not switched on yet." The preview and send routes answer 403 and send nothing.
- On: the panel, preview and send work as described in A13.

Turn it on only after Caleb approves the email wording (the footer in `youthMessageEmail` and the line under the message in
`EMAIL_WHY_LINES.YOUTH_DIRECTOR_MESSAGE`).

## Safety points

- Send carries the family count the preview showed. If the group now reaches more families, Send is refused (409, "The group changed. Preview again.") and nothing is queued. Fewer families is fine.
- Sends take a database lock, so the limit of 5 messages in 24 hours holds when two people press Send at once.
- Each queued email records which roster youth it is for. At delivery the worker checks again that one of them still has direct contact Agreed; if not, the email is skipped with its own audit entry (`YOUTH_DIRECTOR_MESSAGE_SKIPPED_NO_CONSENT`), so a sweep retry after consent was removed sends nothing.
- The unsubscribe link stops all announcements and reminders from the conference. To stop only these messages, the family asks the club director to remove the direct-contact choice (only the account that got the membership application link sees the child on its Profile).

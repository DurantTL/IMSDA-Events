# How long sent messages are kept (#179)

Sent messages are deleted after one year. A message that belongs to an event is deleted only when the event also ended
more than one year ago, so each event runs on its own clock. Dates are compared as calendar days (the message in
conference time, the event's end in its own time zone).

The scheduled outbox sweep does this in batches after it has sent what is waiting, and records counts only in the audit
log (`MESSAGE_HISTORY_EXPIRED`).

**Removed:** sent, captured, failed, suppressed and cancelled messages with their delivery attempts, provider notices and
file links; stored message attachments and registration PDFs that no message uses; addresses and names on the approved
list of a finished scheduled email; the club's own copy of a club message.

**Never removed:** messages still waiting or being sent; anything under a legal hold (event or person); messages with a
private file link that has not expired; the do-not-send and unsubscribe lists; the audit log; invoices, their PDFs and
payments; drafts and templates. Community posts and club group chat have their own rules.

**Kept with the content removed:** the record of who an invoice email went to (the address is removed), the only record
of a bounced or spam-marked address that the do-not-send list does not cover (the address stays), and the held parent
sign-up notice while its event still has sign-ups waiting.

To see what would be deleted, counts only, without changing anything:

    npm run messages:retention-preview

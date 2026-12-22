# 0023: Event photo sharing

- Status: Accepted. The repository owner approved building it on December 22, 2026 (#314).
- Module: "Event photos" (`event-photos`), off by default.

## Context

Attendees want to share photos from an event with the other people who attended it. Photos can show children, can be
someone else's copyrighted work and can carry location data, so #314 was held for an owner decision on storage,
takedown ownership, minors and copyright.

## Decision

### Where it is on

- The module is off until staff turn it on for an event. Off means no upload, no viewing and no registration question,
  checked on the server.

### Who can do what

- Upload: a signed-in attendee account with an active (submitted or confirmed) registration for the event, adults only.
  An account known to be under 18 is refused, and every upload also needs the "I am 18 or older" confirmation.
- Staff approve every photo before any other attendee sees it. A waiting photo is visible to its uploader and to
  authorized staff only.
- An approved photo is visible only to people registered for that event. It is never public and never part of an
  export, an email or a social post.
- Review and takedowns belong to the event's communications staff (the community moderation permission). They work in
  the community moderation area, with or without the community module.

### Takedown and copyright

- The uploader can delete their own photo at any time.
- Any registrant can ask for a takedown, including for copyright. The photo is hidden at once, until staff decide.
- People without an account are told to email the event's help email, or the platform's general help address (support@
  by default) when the event has none.

### Children

Children may appear, including in group photos, with a parent's permission. The uploader picks one of: no children
shown; only my own children (and ticks wording 1); includes other children. To approve a photo with children, staff see
which of the event's children have a recorded yes and confirm "every child shown has permission". Reject when unsure.

The approved wording lives in `modules/event-photos/wording.ts`, one constant each with a version. Change it only with
the owner's approval, and raise the version.

- Wording 1 (upload tick box): "I am the parent or legal guardian of every child shown in this photo. I give permission
  for it to be shown to people registered for this event. I can remove it at any time."
- Wording 2 (optional, one per child, unticked means No): "Photos that include my child, [name], may be shown to other
  people registered for this event. They will not be posted publicly. I can change my answer or ask for a photo to be
  removed at any time."

Nobody under 18 gives a yes, and nobody gives one for themself. The question is not offered for the registration's own
contact, or at all when that contact is known to be under 18. A No is always accepted for a child with a recorded yes.
The page sends only the answers that changed, each naming the answer it showed, and a yes drawn from an older answer is
refused. When a yes is refused, the other answers in the same save, every No included, are saved first.

**Is an address the attendee's own?** An attendee can carry the contact's or account's email address (on their person
record or in their registration answers). They are treated as the holder when the last name matches and the first name
is the same or one starts the other, or the full name is the same. Otherwise a parent is assumed to have typed their own
address on a child's row. The parent question and the upload age check use this one rule.

Each answer to wording 2 is kept as a new row with who answered, when and the wording version; earlier rows are never
changed. Permission is never inferred from the Pathfinder or Adventurer photo release forms.

**Withdrawing a yes** hides, until staff check them again, the event's approved photos marked as including other
people's children, and the approved "only my own children" photos uploaded by the registration whose answer changed.
The system does not know which child is in which photo (there is no face recognition), so it hides more rather than
less.

**Cancelling a registration, giving a child's seat to someone else, or anonymizing the child withdraws that child's
yes.** A No is recorded and the same photos are hidden. This is applied when event photos or permissions are next read,
whichever screen or process made the change. It looks at the state at that moment: a registration cancelled and restored
before anything is read keeps its earlier yes. After a No has been recorded, a new yes is needed.

### Files

- JPG, PNG or WebP, up to 10 MB, 20 photos per person per event, no video. A caption doubles as the alt text.
- Every photo is re-encoded, which removes location and other metadata.
- No virus scanner is connected (`modules/event-photos/scan.ts` is the place to add one). Only the re-encoded image is
  stored.
- Files are on the server's private upload volume (`ASSET_STORAGE_DIR`) and are delivered only through routes that
  check who is asking.

### Retention and deletion

- Photos and their files are deleted 90 days after the event ends, by the retention sweep.
- They are also deleted when the uploader is anonymized and when the event is deleted. For anonymization this covers the
  person's linked accounts and the account at their own address. An account reached only through a registration they
  hold (its contact address, or uploads made against it) loses only the photos uploaded against those registrations, and
  is left alone when its address is another person's. An account explicitly linked to someone else is left alone. The
  photos are hidden in the same step; if a file cannot be deleted, the sweep tries again.
- The sweep also deletes stored photo files that no record points to, once they are a day old.
- A rejected photo's files are deleted at once; its record stays so the uploader can see the decision.
- The permission answers (yes or no, who and when) stay after the photos are gone, until the event is deleted.
- Uploads, decisions, takedowns, permission changes and deletions are written to the audit log, without image data or
  file paths.

## Choices made while building

- The permission question is not part of the registration form itself. It is offered on the confirmation after
  registering, on the private manage page and on the attendee's event page. It is not asked on club, group or
  general-link registrations, where the contact is not the child's parent; those children have no recorded yes.
- A staff approval of a photo with children is refused when any No was recorded after the staff page was opened.
- A person can ask for a takedown again after staff dismissed their earlier request.
- Under an event that verifies every edit, a private link can give a first answer or withdraw permission, but turning a
  No back into a Yes needs a sign-in.
- Under 18 is judged from the birth date or age on record when there is one. When nothing is known, the confirmation
  tick box is what applies. For an upload, when the account's own person records say nothing, attendees on its
  registrations whose own address it is (the rule above) count too.

## Runbook

1. **Turn it on:** enable "Event photos" in the event's modules. Ask parents to answer the permission question.
2. **Review:** open Attendee community for the event. Check each waiting photo. For a photo with children, compare with
   the list of children with permission. Reject when unsure, or when the photo looks copied from someone else.
3. **Takedowns:** a requested photo is already hidden. Remove it, or dismiss the request to show it again.
4. **Hidden for re-check:** after a parent withdraws permission, approve again only the photos that do not show that
   child, and remove the rest.
5. **Email requests:** find the photo in the approved list and remove it.
6. **Turn it off:** disabling the module hides everything at once. Retention still deletes the files on schedule.
7. **The clean-up trusts the connected database:** it deletes stored photo files that database has no record of. Never
   point an empty, new or other environment's database at the live upload volume.
8. **Backups:** a server backup that includes the upload volume keeps a deleted file until that backup ages out.

## Limits of the name and address rules

- Anonymization deletes nothing from an unlinked account whose address a registration gives to a contact with a different
  name. If that account really was the person's (a nickname, say), its photos go with the 90-day clean-up, or staff
  remove them.
- The age checks still count whoever holds an address on their person record. Where a child's record carries a parent's
  address this can refuse the parent; it errs toward refusing.
- A minor whose contact name differs from their attendee name (Liz and Elizabeth) reads as a child whose parent typed
  the address, unless another record shows their age.

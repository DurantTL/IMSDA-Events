# Profile photos (#1640)

First slice: staff accounts (`User`) only. Attendee photos, photos a club director adds for members without accounts,
Registrations and check-in station photos (#1577), Staff and access list photos and children are later slices.

## What is stored

- Table `ProfilePhoto`: one row per staff account, holding two storage keys, the 512 px file's size and checksum, when it
  was stored and, if a system administrator removed it, when and by whom. No image bytes are in the database.
- Two WebP files in the shared asset storage (`modules/events/asset-storage.ts`, partition `profile-photos`): a 512 px
  square and a 128 px square. File names are generated; nothing comes from the request.
- The upload is checked from its bytes (JPEG, PNG or WebP; never the claimed type), capped at 5 MB, decoded with a pixel
  limit and re-encoded, so location and other hidden camera data are not kept. The browser shrinks the photo first
  (center square, 512 px), so a large phone photo works. A file that cannot be decoded (a HEIC the browser could not
  open, a corrupt file) gets: "That photo could not be read. Please choose a JPG or PNG."

## Where it shows

- The person's own `/profile` page, the header account button and the account popover.
- The event Staff page (`/staff`) list.
- A system administrator's Staff and access page for that staff member (with the Remove photo button).

It never shows on public pages, emails, exports, CSV downloads, printed name badges or the attendee community.

## Who can see a photo

Photos load only through `GET /api/profile-photos/[userId]` for a signed-in staff user. The viewer must be the person, a
system administrator, or hold MANAGE_STAFF on an event where the person is on the staff list (the same people who see
them on the Staff page). Anyone else gets "not found", the same as a person with no photo. Responses are not cached
(the site sends `Cache-Control: no-store`), are `nosniff` and sandboxed, and carry no referrer. Page URLs end in
`&v=<uploaded time>` so a new photo always shows as a new address.

## Change, removal and deletion

- Change or remove at any time from `/profile`. Removing deletes both stored files, not just the link.
- A system administrator can remove an inappropriate photo (`DELETE /api/profile-photos/[userId]`). The files are
  deleted, the row keeps a "removed by staff" time, the action is written to the audit log (no image data or file
  paths), and the person sees "A staff member removed your profile photo on <date>. You can add a different one." until
  they add a new one.
- When a person is anonymized (`modules/people/anonymization.ts`), the photos of staff accounts linked to that person
  through `UserPersonLink` are deleted after the anonymization commits. This is best effort and logged; a file error
  never fails the anonymization, and a repeat call retries it. Any earlier staff-removal notice (and who removed
  the photo) is cleared at the same time.
- Deleting the staff account deletes the row (cascade). The stored files are not removed by the database cascade; an
  account-deletion flow must call the removal first (there is no such flow yet).

## What is left

- Attendee `/account/profile` photos, club-director-added photos, Registrations and check-in station photos, People &
  access list avatars.
- A sweep for stored files that have no row (for example after a crash between writing files and saving the row).

## Second slice: attendee accounts and director-added photos (#1640, Dec 12 decision)

- Table `MemberProfilePhoto` (one row per attendee account, or per roster member; a database check allows exactly one
  owner). Same processing and storage as staff photos (`modules/profile-photos/member-photos.ts`); two WebP files in the
  `profile-photos` partition.
- Attendee accounts add, change and remove their own photo on `/account/profile` (`/api/attendee/profile/photo`).
- A club director or deputy adds a photo for an adult or staff roster member with no account, from Roster, Actions,
  "Profile photo". Behind the Platform settings switch "Photos added by club directors" (`PlatformSettings.clubMemberPhotosEnabled`,
  OFF by default; stays off until the consent wording in `docs/decisions/0019-director-added-member-photos.md` is approved).
  The consent text is one constant (`member-photo-domain.ts`); each stored photo keeps the wording version.
- Adults only, on the server: a youth or underage roster row (or a row with a reported age under 18) is refused on write and
  never served on read. A person with an account cannot have a photo added by a director.
- Reads: `GET /api/member-photos/[account|roster]/[id]`, signed in. Allowed for the person, a system administrator, staff with
  check-in or registration permission on an event where the person is registered, and (roster photos) the club's director
  or deputy. Everyone else gets "not found". A system administrator can remove a photo (`DELETE`, audited).
- Shown on `/account/profile`, the director screen and the check-in desk row. Never public, in emails, exports or badges.
- Audit actions: `MEMBER_PHOTO_ADDED`, `MEMBER_PHOTO_REMOVED`, `CLUB_MEMBER_PHOTOS_SWITCHED` (no names, images or paths).
- Deleted when the roster member is removed (`removeRosterMember`), when the person is anonymized, when a transfer erases
  the sending row, when a club (organization) is deleted, and when an edit makes the row not an adult row (type changed to
  youth or underage, or a reported age or birth date under 18).
- Review fixes (Dec 12):
  - Reads load the roster row for every viewer, system administrators included, and need an active adult row. A director
    reads only while the roster's second-step unlock is open (`getRosterAccessState` is `OPEN`) and the role can manage the
    team; a staff member acting as that club's director (Clubs Administrator or system administrator) may view the photo
    they upload. The person's own linked account may view it.
  - Accounts hold no birth date. ASSUMPTION (Caleb to confirm): an account's own photo is refused, hidden from the
    check-in desk and not offered on `/account/profile` while a person linked to it has an active YOUTH or under-18 roster
    row; and the check-in desk shows a photo only when the arrival's attendee type is an adult type
    (`classifyAttendeeType` is `ADULT`; an unknown or youth type never shows one).
  - A person who later gets an account sees a director-added photo on `/account/profile`, labelled "Added by ...", and can
    remove it (`DELETE /api/attendee/profile/member-photos/[memberId]`, checked on the server against the account's linked
    person). The director's own removal keeps working after the person has an account.
  - The switch cannot be turned on while the consent wording is still a placeholder (refused on the server, 409). Turning it
    off hides director-added photos from every view and from the check-in desk; the photos are kept, not deleted, and show
    again if the switch is turned back on. Nobody can add one while it is off.

## Third slice: showing an account's photo to other members

- `AttendeeAccount.showPhotoToMembers`, off by default, set on `/account/profile` (`PATCH /api/attendee/profile/photo`,
  audited as `MEMBER_PHOTO_SHARING_CHANGED`). Turning it on needs an adult account with its own photo (no youth account, no
  under-18 roster row, registration or roster match; `npm run test:member-photo-sharing`); turning it off
  always works. Removing the photo (by anyone, or anonymization) turns it off.
- Shows only where the viewer already sees the name: event community posts, replies, search results, "@" suggestions and
  "Who is coming", and club group messages and search results. See `modules/community/README.md` and
  `docs/CLUB-GROUP-CHAT.md`.
- Director-added photos and staff photos are never shared this way.
- A system administrator removes an account's photo under Staff and access, on the person's page.

## Still left

- A sweep for stored files with no row; deleting the photo files when an attendee account is deleted (#1519 has no flow yet:
  call `removeAccountPhotoQuietly`); photo on the Registrations list and People & access attendee pages; children (separate decision).

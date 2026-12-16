# 0019: Photos a club director adds for adult members (#1640)

Status: consent wording APPROVED by Caleb (Dec 15, 2026), version v1. The switch on Platform settings is still OFF until a system administrator turns it on.

## What is decided (Caleb, Dec 12, 2026)

- Adults add, replace and remove their own profile photo (staff accounts and registration accounts).
- A club director or deputy may add a photo for an adult member or adult staff member who has no account. It is built
  behind a switch on Platform settings ("Photos added by club directors") that is OFF by default and stays off until the
  consent wording below is approved.
- No photos of children or minors anywhere. The server refuses a youth or underage roster row, and a row whose reported
  age is under 18, on every write and every read.

## How the feature behaves when it is on

- The director opens Roster, the member's Actions menu, then "Profile photo". The menu item only appears for an active
  adult or staff row whose person has no account, and only while the switch is on.
- The screen shows the consent text (from one constant, `CLUB_MEMBER_PHOTO_CONSENT_TEXT` in
  `modules/profile-photos/member-photo-domain.ts`) with a tick box. The photo cannot be chosen until it is ticked, and the
  server refuses an upload that does not carry the wording's version.
- The photo is labeled "Added by [director]". When the person gets an account, they can replace or remove it.
- Each add and removal is written to the audit log with the consent version, never with the image or a file path.
- The photo is deleted when the member is removed from the roster, or when the person is anonymized.

## Draft consent wording (for Caleb to approve or change)

Shown to the director, with a tick box:

> I asked this adult, and they said yes to me adding their photo to the club roster so conference staff can recognize
> them. I will remove it if they ask. The photo is shown only to club leaders and to event staff who already see this
> person. It is never printed, emailed, exported or shown publicly.

Tick box: "I have read this and the member agrees."

Short alternative (one sentence):

> This person has agreed to have their photo added here so staff can recognize them.

## What Caleb needs to do

1. Approve or edit the wording above.
2. Tell the builder to replace the placeholder text and set the version (for example `v1`). The placeholder is in one place.
3. Switch the setting on in Platform settings when ready.

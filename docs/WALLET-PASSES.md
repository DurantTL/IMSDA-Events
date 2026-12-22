# Apple and Google Wallet passes (#267)

An optional button beside each ticket's QR code. Most people use the confirmation email, print it, or are looked up
by name at check-in; all of that works the same with or without wallet passes.

Nothing shows to attendees until **both** are true:

1. a system administrator has added an Apple or Google account under Platform settings, Alerts and technical, and
2. the **Wallet passes** feature is on for the event (off by default).

## Apple

You need the conference's Apple Developer account. No Mac is needed.

1. Platform settings: **Download request file**.
2. developer.apple.com: Certificates, Identifiers & Profiles, Identifiers, add a **Pass Type ID**
   (for example `pass.org.imsda.events.ticket`).
3. Open it, **Create Certificate**, upload the request file, download the `.cer`.
4. Platform settings: upload the `.cer`.

The certificate expires; the panel shows the date. To renew, repeat steps 1, 3 and 4. The old certificate keeps
working until the new one is uploaded. Apple's G4 intermediate certificate is in the code
(`modules/wallet/apple-wwdr.ts`, expires December 10, 2030).

## Google

1. [Google Pay & Wallet Console](https://pay.google.com/business/console): create a Google Wallet issuer account and
   note the **Issuer ID**.
2. Google Cloud: turn on the Google Wallet API, create a service account and download its JSON key.
3. In the Wallet console, add the service account's email as a user.
4. Platform settings: enter the Issuer ID and upload the key.
5. Save a test pass, then request publishing access in the console. Until Google approves it, passes are marked
   test only and only test users can save them.

## What a pass holds

The event name, dates and place, the attendee's name, and the same signed check-in code as the web QR. Check-in
refuses a cancelled registration whether or not a pass is still on a phone.

## Not included

- Passes already on a phone are not updated or removed when an event or registration changes. Saving again gives a current
  pass.
- No warning before the Apple certificate expires; the button disappears when it does.
- The Google Wallet link carries the attendee's name to Google (the page says so beside the button).
- One look for all events (no per-event logo or colors).
- No wallet links in emails.
- The buttons are plain buttons, not Apple's or Google's badge artwork. Check each company's brand rules before
  turning this on for the public.
- Try each provider on a real phone before turning it on for an event.

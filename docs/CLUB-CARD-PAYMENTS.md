# Club card payments

Part 1 of 5 (#2093). A club's card payments go into the **local church's own** payment account (Square, Stripe or PayPal), signed off by the church treasurer. This part only connects and approves the account. It charges nothing and
refunds nothing (checkout is #2094, refunds #2095, Stripe #2096, PayPal #2102; all built). Conference events keep using the conference Square account, unchanged.

## How it works

1. A club turns on **Card payments** in Club settings (off by default). A club that never does sees nothing new.
2. The club's director or deputy opens **Card payments** and chooses **Connect Square**. They sign in at Square and allow
   the app. The app asks only for `PAYMENTS_WRITE`, `PAYMENTS_READ` (payments and the
   refund records on them) and `MERCHANT_PROFILE_READ` (the business name and main location).
3. Back on this site the connection is saved as **waiting for approval**. A connection can't take payments until
   conference staff approve it.
4. Conference staff (a system administrator or an active Clubs Administrator) use **Clubs > Club card payments**
   (`/admin/clubs/card-payments`) to approve, pause, resume or disconnect. They see the club, provider, business name,
   status and dates. They never see totals or credentials.
5. Disconnecting (by the club or by staff) stops card payments for that club at once, deletes the stored tokens and asks
   Square to revoke the access. If Square can't be reached the disconnect still stands and the audit trail says the revoke
   was not confirmed.

Checkout (#2094) must call `canClubTakeCardPayments(clubId)` (`modules/club-payments/repository.ts`) before every charge. It
is true only for an APPROVED connection on an active club that still has the feature on, and is never cached.

## Who can do what

| Person | Connect, disconnect | See the club page | Approve, pause, resume |
| --- | --- | --- | --- |
| Club director, deputy (and staff acting as the director) | Yes | Yes | No |
| Club registrar, reporter | No | No (not found) | No |
| Another club's director, an Area Coordinator | No (not found) | No (not found) | No |
| System administrator, Clubs Administrator | Disconnect only, on the staff page | No | Yes |
| Signed out | No | No | No |

The club side uses the same gate as the other director-only club features (`editProfile`, behind the roster's sign-in and
authenticator step). Disconnecting works even after the club has switched the feature off.

## Safety rules

- Square's OAuth tokens are sealed with the personal-data key in `ClubPaymentConnection.sealedAccessToken` and
  `sealedRefreshToken`, each for its own row, and registered in `modules/security/sealed-columns.ts` so key rotation covers
  them. They are wiped on disconnect.
- Tokens, the one-time code and the Square application secret are never logged, returned by a route, put in a page, an
  export, an error message or an audit entry. Audit text holds ids, the provider and the status only.
- The connect step stores only a hash of its `state`, bound to the club, the person and the provider. It is used once and
  expires after 10 minutes. The callback also re-checks that the same person is signed in with the same club role.
- At most one connection per club that is not disconnected (a partial unique index).
- Sandbox only until a human turns on production: the same `SQUARE_ENVIRONMENT` and `SQUARE_ENABLE_PRODUCTION` rules as the
  conference's Square settings apply.

## Server settings

Set these from the conference's Square developer app (`.env.example` lists them with empty values). Without them the club
page says plainly that Square connections are not set up.

- `SQUARE_OAUTH_APPLICATION_ID`, `SQUARE_OAUTH_APPLICATION_SECRET`: the OAuth application. A sandbox id starts with
  `sandbox-` and works only while `SQUARE_ENVIRONMENT=sandbox`.
- In the Square developer app, register the redirect address `APP_BASE_URL` + `/api/club-payments/square/callback`.

## Part 2: paying a club charge by card (#2094)

A **club charge** (`ClubCharge`) is one amount a club asks a payer for. It is generic: a director types one in today (source
`MANUAL`); club dues (#2141) and club form fees (#2100) will create charges of their own (`DUES`, `FORM_REPLY`).

1. A director or deputy opens **Card payments > Open charges** (`/account/clubs/<club>/card-payments/charges`, only once the
   conference has approved the connection) and makes a charge: what it is for, the club's price, an optional roster
   member and whether the payer pays the card fee (default yes, using the event card path's own calculation,
   `processingFeeForSubtotal`: 2.9% plus 30 cents, grossed up so the club nets its price).
2. The charge has a private pay link (`/pay/club/<token>`). Only a SHA-256 of the token is stored, so the link is shown once
   when it is made. **New pay link** replaces it (the old one stops working); **Email link** sends a new link, in the club's
   name, to one address the director types. A charge can be cancelled while it is open and no payment is being confirmed.
3. The payer opens the link (no sign-in), sees the club, what it is for, the amount, the card fee and the total (all worked
   out on the server), types a receipt email address and pays with Square's own card fields against the **club's** account and
   location. The browser sends only Square's one-time token, a request key and the email, never an amount.
4. The pay route (`startClubCardPayment`) writes a durable `ClubCardPaymentAttempt` before contacting Square, with stable
   client and provider idempotency keys and one active attempt per charge (`activeChargeKey`). It checks the connection is
   approved and the feature on again right before the call, and calls Square with the club's unsealed token. A paused or
   disconnected club has no card option; an attempt that never reached Square when that happens is closed as unsent.
5. Only the signed webhook (`/api/webhooks/square-club`, key `SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY`) marks a charge paid. The
   payment is matched through the reference we sent (the attempt id), and counts only when the event's `merchant_id` is
   the account the attempt was made against and the connection's own, with the same location, amount and currency. Each
   Square event id is recorded once (`ClubCardWebhookEvent`) in the same transaction as its effect, and the attempt and
   charge rows are locked while they move, so duplicates and retries never count twice. A payment that cannot be applied
   (the charge is already paid or cancelled, or the amount differs) is kept as evidence and raises an urgent alert with ids
   only. A success receipt is emailed to the payer in the club's name.
6. Two clubs of one church may connect the same Square account. Payments are then told apart by the server's own attempt
   reference (the attempt id sent to Square as the payment reference), never by the account alone.
7. An attempt Square accepted but that has had no signed confirmation for an hour is looked up at Square by its payment id,
   with the club's own token, when the pay page, the pay route or the director's list next sees it. The answer is applied
   by the same code the webhook uses (paid, or failed and the charge freed), with the same account, location and amount
   checks. If Square cannot be reached, the attempt is left as it is.

## Payment plans (#2289)

A director or deputy can split an amount into 2 to 6 dated payments of at least $10 (`ClubPaymentPlan`), equal with leftover
cents on the first. Each part is an ordinary `ClubCharge`, so paying, receipts, refunds and the ledger are unchanged. No card
is saved and nothing is charged automatically unless automatic charges (below) are switched on, offered on the plan and
chosen by the payer.

- The outbox sweep (`modules/club-payments/plan-emails.ts`, from 8 a.m. Central, at most 100 emails a run) emails a part's
  pay link once its due date comes, and one reminder 7 days after that first email if it is still unpaid. Each email makes a
  new link, which replaces any earlier one. A part is held, and tried again later, while a payment is being confirmed, the
  club cannot take card payments, or email is not set up.
- A queued email whose link was replaced, or that would go while the part cannot be paid, is cancelled and sent again later.
  Before sending, the sweep looks up payments stuck for over an hour (at most 20 a run). A Square send that never returned a
  payment id is not freed by the sweep; it is closed when the payer next tries to pay.
- Refunds are taken off what a plan shows as paid.
- Due dates may be at most a year ahead.
- **Cancel unpaid payments** cancels every open part that has no payment being confirmed. Paid parts stay paid.
- The payer's email address is cleared once no part is waiting to be paid.

## Automatic charges (#2366)

Off unless the server setting `CLUB_AUTOPAY_ENABLED` is exactly `true`. While it is off there is no box on the pay page, no
new Square permission is asked for, no card is saved and nothing is charged.

- **Offer:** the director ticks "Offer automatic card charges" on a new plan. Square and Stripe only, never PayPal.
- **Consent:** while paying one part, the payer may tick an unticked box covering the unpaid parts due after that day. The
  wording (version 1), the clause listing dates and amounts with any card fee, each charge id and total, and the time are kept
  (`ClubAutopay`, `ClubAutopayItem`). One live record per plan. No card number is stored: only the payment company's customer
  and card references and a short label such as "Visa ending 1111".
- **Card saving:** after the opting-in payment is confirmed by the signed webhook, the card is saved (Square: a customer, then
  a card from the completed payment; Stripe: the card saved by Checkout). If that fails the payment stands, the payer is
  emailed, and pay links continue.
- **Charging:** the outbox sweep (`modules/club-payments/autopay-charges.ts`, from 8 a.m. Central, a bounded number a run)
  charges a part from the morning of its due date, only for the agreed amount, on the same connection, while the club can take
  card payments. It uses the same attempt table as a manual payment (one active attempt per charge, the idempotency key
  written before the provider is called), and only the signed webhook or the existing lookup marks it paid. No platform fee.
- **Refused:** only the card's own refusal counts. It is tried once more 3 days later. Then charging stops for that part,
  the payer is emailed an ordinary pay link and the director and deputies are told.
- **Other errors** (our keys, permissions, a request the company will not accept): staff are alerted, the payer is not
  told the card failed, no try is used up and it is tried again the next day. After 3 such sends the part goes back to its
  pay link, the director is told and staff are alerted.
- **Late:** a part more than 7 days past its due date is not charged; its pay link is emailed and the director is told.
- **Pay link already sent:** a part whose pay link was emailed (switch off, card not yet saved) is never charged
  automatically afterwards.
- **No answer:** the part stays "payment being confirmed" and no new key is ever made. Stripe sends with the same key, and
  the same stored request, are repeated only within 23 hours of the first try, and on a repeat only a card refusal is taken
  as an answer. Square does not publish how long a key is kept, so a Square send that got no answer is never repeated.
  After 23 hours it raises a review alert, and it is listed on **Admin > Club card payments**. A system administrator or
  Clubs Administrator looks in the church's payment account and, only if the charge is not there, presses **Confirm not
  charged**; the payer then gets a pay link.
- **Removing the card:** after charging stops, the saved card is disabled (Square) or detached (Stripe) by the next
  sweep. A disconnected account can no longer be reached, so its cards stay with the payment company.
- **Cards that can stay at the company:** a card can be saved there but never recorded here (Stripe keeps it when the
  checkout completes even if setting up then fails; Square can create the customer or card before a later step fails), and
  the company can refuse to remove one, after which this site drops its reference. This site never charges such a card. The
  church can remove it under Customers in its own Square or Stripe dashboard.
- **Stopping:** the link in the payer's emails (`/pay/club/stop/<token>`, a button on the page), the director's "Stop
  automatic charges", cancelling the plan, or disconnecting the account. A charge already sent may still go through.
- **Emails:** confirmation with the schedule, a receipt for each automatic charge, and decline notices. The ordinary due and
  reminder emails are held back for covered parts while charging is on.

### Setting it up (a person does these)

1. Apply the migration `20270412000000_club_plan_autopay`.
2. In the Square developer app that owns club payments, no new webhook events are needed (`payment.created` and
   `payment.updated` cover automatic charges).
3. In Stripe, add `payment_intent.succeeded`, `payment_intent.payment_failed` and `payment_intent.canceled` to the
   connected-account webhook endpoint at `/api/webhooks/stripe-club`, next to the events already listed below.
4. Set `CLUB_AUTOPAY_ENABLED=true`.
5. If `STRIPE_CONNECT_SECRET_KEY` is a restricted key, it also needs write access to PaymentIntents, Customers and
   PaymentMethods, next to Checkout Sessions (write) and accounts and refunds (read). Confirm this in test mode: a key
   without it raises the review alert instead of charging.
6. A Square account connected before this setting was on lacks `CUSTOMERS_READ` and `CUSTOMERS_WRITE`. The director
   disconnects and connects it again, and the conference approves the new connection. Pay links work until then. Disconnecting
   also stops any automatic charges on the old connection.
7. Test in sandbox / test mode first, with test cards only: make a plan with two parts and the offer ticked; pay the first
   part with the box ticked; check the confirmation email and the saved card label; make the second part due today and run the
   outbox sweep after 8 a.m. Central; check the charge shows paid only after the webhook, and the receipt; repeat with a test
   card that declines on a later charge; try the stop link.

## Refunds and ledger lines (#2095)

8. **Refunds are made in the church's own Square dashboard**, never in this app. The same signed club webhook handles
   `refund.created` and `refund.updated` (`modules/club-payments/charge-refund.ts`). A refund names the payment it came out
   of; that payment must be the one a SUCCEEDED attempt recorded, the event's `merchant_id` must be the account the attempt
   was made against and the connection's own, and the location and currency must match, so a refund in club A's account can
   never reach club B's charge. Only COMPLETED refunds count. Each is kept once in `ClubChargeRefund`, unique on Square's
   refund id, so the created and updated events of one refund, and any repeat, add it once. Partial refunds add up on the
   charge (`refundedCents`, `lastRefundedAt`); the total can never pass what the payer paid (`paidCents`), and a refund that
   would is kept out of the total and raises the same urgent alert. The charge stays `PAID` (it can't be paid again) and the
   director's list and the payer's page show "Refunded" for a full refund; a partial refund keeps the "Paid in full" chip with a line under it ("partly refunded $20.00 on Dec 3, 2026"), and the payer's page says "Partly refunded" in its notice. The audit entry
   holds ids and amounts only. Only the payment that was counted as paying the charge (`paidByAttemptId`) can be refunded
   on it: a refund of a second payment, or of one taken for a cancelled charge, is kept as a record only and changes nothing
   (outcome `REFUND_OF_REVIEWED_PAYMENT`). The migration fills in `paidByAttemptId` for charges already paid by card before it ran. A completed refund that arrives before its payment is counted raises the urgent
   alert (`REFUND_BEFORE_PAYMENT`), as Square will not send it again. A refund of a payment id we do not know is ignored.
   Refunds made after a church disconnects its Square account will not arrive, because Square stops sending notices once
   access is revoked.
9. **Ledger lines.** When the club has the optional ledger (#1693, `club-ledger`) on, each counted card payment is a
   money-in line for everything the payer paid, and each completed refund a money-out line (category "Other",
   `modules/club-payments/charge-ledger.ts`), added in the same transaction. The line's idempotency key is the attempt id or
   the refund row id, so it is added once and a line the treasurer voided stays voided. A club without the ledger gets no line,
   and turning the ledger on later does not back-fill. A refund line is added only when the club's ledger already has that payment's line, so the ledger never shows a refund without its payment (the refund still counts on the charge). Ledger lines are seen only by the club's director and deputy.
10. **Conference money is separate.** None of this reads or writes the event card path (`Payment`, `Refund`,
    `SquareWebhookEvent`), so the conference's Square reports and the event money report do not change.

**Before deploying #2095:** in the Square developer app that owns the club webhook subscription, add `refund.created` and
`refund.updated` to the events subscribed at `/api/webhooks/square-club` (next to `payment.created` and `payment.updated`).
No new setting or key is needed. Until they are added, refunds made in a church's dashboard are not seen.

Conference events keep their own Square path (`modules/payments`), unchanged.

Server settings for part 2 (`.env.example`): `SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY` and, if the public address differs,
`SQUARE_OAUTH_WEBHOOK_NOTIFICATION_URL` (default `APP_BASE_URL` + `/api/webhooks/square-club`). In the Square developer app,
subscribe that URL to `payment.created`, `payment.updated`, `refund.created` and `refund.updated`. Without the key the pay page offers no card option.

## Token renewal

`renewDueClubPaymentTokens()` runs on every scheduled outbox sweep (`/api/internal/outbox/sweep`, job
`club-payment-token-renewal`). It renews up to 10 connections (and stops after about 30 seconds of work) whose access token has under 7 days left, replacing the stored
tokens only if the connection is still not disconnected. A failure is counted and tried again on the next sweep.

## Stripe (#2096)

A church can connect **Stripe** instead of Square. Everything above (approval, pause, resume, disconnect, the per-charge
card-fee choice, the pay link, refunds, ledger lines, who can do what) works the same; only the payment company differs.

- **Connect:** the club's Card payments page shows **Connect Square** and/or **Connect Stripe**, each only when the server has
  that company's settings. Stripe uses Stripe Connect OAuth for a **Standard** account, so the church keeps its own Stripe
  dashboard and pays Stripe's fees itself. A club has one live connection, Square or Stripe, never both. Two clubs of one
  church may connect the same Stripe account; payments are told apart by the attempt reference, as with Square.
- **Charges** are **direct charges on the church's account**: the platform's secret key with the church's account id in the
  `Stripe-Account` header. The platform takes **no application fee**; the conference takes no cut.
- **Checkout** is a Stripe-hosted **Checkout Session** (card only). The payer clicks Pay on the pay page, is sent to Stripe's
  own page and comes back to the pay link (`?stripe=paid` or `?stripe=canceled`). A card number never touches this site. The
  amount is still worked out on the server; the browser sends only a request key and the receipt address. A payer who
  leaves Stripe's page without paying, or opens the link again, is sent back to the same checkout (not a second one); a
  checkout expires after about 31 minutes, which frees the charge. While a checkout is open the pay page shows a **Continue to
  Stripe** button (it never says "payment sent" for an unpaid checkout), and a page restored with the Back button resets its
  button. The payer's address is **not sent to Stripe** (a reopened checkout is never pre-filled with someone else's); it is
  kept on our side for the receipt, and the latest payer's address is the one used. Pausing or disconnecting a club asks Stripe
  to expire its open checkouts (best effort); one that could not be ended still stops by itself within the 31 minute window.
  A charge cannot be cancelled while a checkout is open, so cancelling never leaves one behind.
- **Confirmation:** only the signed connected-account webhook (`/api/webhooks/stripe-club`) marks a charge paid. It is read
  into the same shape as a Square event and applied by the same code, so the club is found by the connected account (`account`
  on the event, the "merchant"; a Stripe account has no separate location, so the account stands in for it), the amount and
  currency must equal the attempt's, each event id is recorded once, and duplicates, a wrong account or a bad signature change
  nothing. The signature is Stripe's `Stripe-Signature` (HMAC-SHA256 of `timestamp.body`, five minute tolerance). An event
  from the other mode (live while in test, or the reverse), or one that does not say its mode, is ignored.
- **Payment id:** the attempt knows its payment by the checkout session id until the payment exists; the paid event carries
  the payment intent, which then becomes the payment id. A refund names the payment intent, so a refund that arrives
  *before* the paid event cannot be matched yet. The refund is held back only when a checkout could actually be its payment:
  one on that connected account, still connected (not disconnected), still waiting for its paid event, in the refund's
  currency, for at least the refunded amount, and started within 24 hours before the refund (never after it). Then the refund is
  **not recorded** and the webhook answers 503, so Stripe sends it again after the payment has been applied. The hold-back
  ends when that checkout is paid, expires or is closed, when the connection is disconnected, or once the refund is more than
  72 hours old: it is then recorded as unmatched, and a completed one raises the urgent alert. A completed refund still held
  back after an hour raises its own alert, **once per refund id**: the alert key sits outside the `system.` keys the alert scan
  clears, and it is never repeated. A refund that no waiting checkout could be (a payment that was never ours, or an unrelated
  open checkout) is a quiet ignore.
- **Refunds** are made in the church's own Stripe dashboard. `refund.created`, `refund.updated` and `charge.refund.updated` are
  read (one refund counts once, by its id; only `succeeded` counts; partial and full; never more than was paid; only the
  payment that paid the charge). `charge.refunded` is not used, so do not rely on it.
- **Disconnect** (by the club or staff) wipes the stored tokens and asks Stripe to deauthorize the account
  (`/oauth/deauthorize`) for the stored account id, without using the church's token; if another club still uses the same Stripe account the link stays and only this club's stored token
  is dropped. The same applies when saving a new connection fails right after sign-in. A church that disconnects the app from inside its own Stripe dashboard is not noticed here yet: that club's
  payments simply stop being confirmed, and staff can disconnect it.
- **Test mode only until a human turns on production.** A live key (`sk_live_` or `rk_live_`) is refused unless
  `STRIPE_CONNECT_ENABLE_PRODUCTION=true` is also set, and the account a church connects must be in the same mode as the key.
- **Shared availability:** `getClubCardAvailability(clubId)` (`modules/club-payments/availability.ts`) says whether a club has an
  approved, active card connection and which company it is with, and whether the server is set up for it. Use it, not a
  Square-only check, wherever a card option is offered for a club.

**Before turning Stripe on (Caleb's steps, test mode first):**

1. In the conference's Stripe account (a platform), turn on **Connect** and set up the platform profile. In **Connect >
   Settings > Onboarding options > OAuth**, switch on **OAuth for Standard accounts** and, in the Test-mode view, copy the
   test **client id** (starts `ca_`).
2. Add the redirect address `APP_BASE_URL` + `/api/club-payments/stripe/callback` (for example
   `https://events.example.org/api/club-payments/stripe/callback`) to the OAuth **Redirects** list.
3. In **Developers > Webhooks**, add an endpoint at `APP_BASE_URL` + `/api/webhooks/stripe-club`, with **Listen to: Events on
   Connected accounts**, and subscribe it to exactly: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.created`, `refund.updated` and
   `charge.refund.updated`. For automatic charges (#2366, below) also subscribe `payment_intent.succeeded`,
   `payment_intent.payment_failed` and `payment_intent.canceled`. Copy the endpoint's **signing secret** (starts `whsec_`).
4. Set these server settings (`.env.example` lists them with empty values): `STRIPE_CONNECT_SECRET_KEY` (the platform's **test**
   secret key, `sk_test_...`, or a restricted key `rk_test_...` that can write Checkout Sessions and read accounts and
   refunds), `STRIPE_CONNECT_CLIENT_ID`, `STRIPE_CONNECT_WEBHOOK_SECRET` and, for real money only after approval,
   `STRIPE_CONNECT_ENABLE_PRODUCTION=true` with the live key and a live client id, redirect and endpoint. `APP_BASE_URL` must
   already be the public address.
5. With the key and client id set, **Connect Stripe** appears on a club's Card payments page; without the signing secret the
   pay page offers no card option. Connect a Stripe **test** account, approve it at **Clubs > Club card payments**, make a
   charge, and pay it with Stripe's test card `4242 4242 4242 4242`; the charge turns to Paid once the webhook arrives.
6. No database migration is needed for Stripe.

## PayPal (#2102)

A church can connect **PayPal** instead of Square or Stripe. Everything above (approval, pause, resume, disconnect, the per-charge
card-fee choice, the pay link, refunds, ledger lines, who can do what) works the same; only the payment company differs. A club
has one live connection, never two.

- **Partner model.** The conference is the PayPal **partner platform**. The church's director clicks **Connect PayPal**, is sent to
  PayPal's partner sign-up, signs in to the church's own **PayPal business account** and grants the conference app permission to
  take payments and refund for it (permission features `PAYMENT` and `REFUND`; no partner fee). The site makes a PayPal *partner
  referral* with our connect state as its tracking id; PayPal sends the person back to `/api/club-payments/paypal/callback`, and
  the site then asks PayPal for that tracking id's account (`merchant-integrations`) and keeps only the church's **merchant id**
  (PayPal's "payer id"), the business name and its status. The merchant id comes from PayPal's own answer, never from the address
  the browser came back to (which is only cross-checked). The account must be able to receive payments and have a confirmed email,
  or nothing is connected. The church gives the site **no token and no secret**: the sealed "access token" a connection keeps is a
  marker made from the merchant id so the shared record works unchanged.
- **Payments** are **PayPal Orders v2** with the church as the seller (merchant of record): the order names the church's merchant id
  as `payee` and is made with the conference's platform credentials and a `PayPal-Auth-Assertion` for that merchant. There is **no platform fee**
  (the order has no `platform_fees`): the church pays PayPal's fees itself and the conference takes no cut. The payer is sent to PayPal's
  own approval page (card or wallet details never touch this site), and the order carries the attempt's id as `custom_id`. The
  payer's address is **not sent to PayPal**; it stays on our side for the receipt.
- **Return and capture.** PayPal sends the payer back to `/api/club-payments/paypal/return/<attempt id>` (a short address keyed by
  the attempt, so the private pay link never travels through PayPal). The order PayPal names must be the one stored on that open
  attempt; the site then **captures it on the server** and sends the payer to `/pay/club/paypal-return`, a short page that says how
  it ended and names no club, amount or person. A payer who cancels there is told so, and the order stays open: opening the pay link
  again shows **Continue to PayPal** (never "payment sent") and sends them to the same order. An order the payer approved but never
  came back to is captured when they reopen the pay link, when PayPal's `CHECKOUT.ORDER.APPROVED` event arrives, or by the
  lookup that runs when someone opens the pay page or the club's charges page (there is no hourly job). The capture goes through the same code as the webhook (merchant, amount, currency, once-only), and PayPal answers a repeat of
  a capture (same request id) with the same capture, so the money is taken once however many of these get there.
- **Confirmation.** The signed webhook `/api/webhooks/paypal-club` is checked with PayPal's **verify-webhook-signature** service
  against the webhook id (the raw body is passed along unchanged). A webhook id belongs to one environment, and an event whose
  addresses say the other environment is ignored too. The club is found by the capture's **payee merchant id** plus the attempt id in
  `custom_id`; the amount and currency must equal the attempt's, each event id is recorded once, and duplicates, a wrong merchant,
  or a bad signature change nothing. If PayPal cannot be reached to verify, the webhook answers 503 (PayPal resends) with no alert; a
  failed verification answers 403 and raises an urgent alert. If a signed event does not name its merchant, the site asks PayPal
  whether the capture belongs to the merchant of the attempt it names, and only then uses it.
- **Payment id.** The attempt knows its payment by the **order id** until the capture exists; the completed capture's id then becomes the
  payment id (the order is kept as an alias). A refund names the **capture**, so one that arrives *before* the capture is applied is
  held back exactly as for Stripe: only when an open order of that merchant (connection not disconnected, same currency, at least the
  refunded amount, started within 24 hours before the refund) could be its payment; then it is not recorded and the webhook answers 503 so
  PayPal sends it again. The hold-back ends when that order is captured, closed, or disconnected, or once the refund is 72 hours old (recorded
  as unmatched, with the urgent alert for a completed one). A completed refund still held after an hour raises its own alert **once per refund id**.
- **Refunds** are made in the church's own PayPal account. `PAYMENT.CAPTURE.REFUNDED` and `PAYMENT.CAPTURE.REVERSED` are read (a reversal is
  counted like a refund, once, by its id); only a completed one counts, partial and full, never more than was paid, only the payment that paid the charge.
- **Pause and disconnect.** PayPal has no call that cancels an order, but an order only moves money when this site captures it, and the capture
  refuses a connection that is no longer approved. So pausing or disconnecting closes the club's open orders on our side (frees the charges), and a
  payer still on PayPal's page cannot finish into the switched-off account. **Disconnecting cannot revoke the church's permission at PayPal** (PayPal
  has no such call): the connection ends here, the stored marker is deleted, and the audit trail records "PayPal did not confirm the revoke". The
  church can remove the app itself in its PayPal account (Account settings, Data sharing).
- **Sandbox only until a human turns on production.** `PAYPAL_PARTNER_ENVIRONMENT=live` is refused unless `PAYPAL_PARTNER_ENABLE_PRODUCTION=true`
  is also set. The default is the sandbox.
- **Shared availability:** `getClubCardAvailability` and `clubProviderPayReady` know PayPal, so a club-made form's fee (`form-charge`) offers it too.

**Before turning PayPal on (Caleb's steps, sandbox first):**

1. **Apply to PayPal to be a partner** (a human step; this is the long pole). In the conference's PayPal business account, request PayPal's
   *Partner / PPCP (Seller Onboarding)* access and get the platform approved to onboard third-party sellers. PayPal must approve the conference before
   any real money. Ask PayPal for the **partner attribution (BN) code** if it issues one.
2. In the PayPal developer dashboard (sandbox first), **create an app** under the conference's partner account. Copy the sandbox **client id** and
   **secret**, and the partner's **merchant id** (the PayPal "payer id" of the conference's account). In the app's features, turn on **Accept payments**
   and the partner/third-party onboarding features that PayPal approved.
3. **Add a webhook** to that app at `APP_BASE_URL` + `/api/webhooks/paypal-club` (for example `https://events.example.org/api/webhooks/paypal-club`) and
   subscribe it to exactly: `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.PENDING`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.DECLINED`, `PAYMENT.CAPTURE.REFUNDED`,
   `PAYMENT.CAPTURE.REVERSED` and `CHECKOUT.ORDER.APPROVED`. Copy the webhook's **id**.
4. **Return address.** Nothing to register for the payer's return (it is sent with each order: `APP_BASE_URL` + `/api/club-payments/paypal/return/<attempt>`).
   For the church sign-up, PayPal returns to `APP_BASE_URL` + `/api/club-payments/paypal/callback`; if PayPal's app settings ask for allowed return URLs, add both
   paths. `APP_BASE_URL` must already be the public address.
5. Set these server settings (`.env.example` lists them, empty): `PAYPAL_PARTNER_CLIENT_ID`, `PAYPAL_PARTNER_CLIENT_SECRET`, `PAYPAL_PARTNER_MERCHANT_ID`,
   `PAYPAL_PARTNER_WEBHOOK_ID`, optionally `PAYPAL_PARTNER_ATTRIBUTION_ID`, and `PAYPAL_PARTNER_ENVIRONMENT=sandbox`. For real money only after PayPal's
   approval: `PAYPAL_PARTNER_ENVIRONMENT=live` and `PAYPAL_PARTNER_ENABLE_PRODUCTION=true` with the **live** app's client id, secret, partner merchant id and webhook id.
6. With the client id, secret and partner merchant id set, **Connect PayPal** appears on a club's Card payments page; without the webhook id the pay page offers no card
   option. Connect a PayPal **sandbox business** account (create one in the developer dashboard's sandbox accounts), approve it at **Clubs > Club card payments**, make a
   charge, and pay it with a sandbox **personal** account; the charge turns to Paid when the capture completes.
7. No database migration is needed for PayPal. A PayPal connect click is good for an hour (Square and Stripe: ten minutes), since PayPal's sign-up can include making an account and confirming an email.

**Not verifiable without a real PayPal sandbox (check these in step 6):** the exact query names on the church's return address (`merchantId` is read as our tracking id,
`merchantIdInPayPal` as the merchant id), the exact fields of the two `merchant-integrations` answers (the tracking-id lookup gives `merchant_id` and `tracking_id`; the seller status for that merchant gives `legal_name`, `payments_receivable`,
`primary_email_confirmed` and the `oauth_integrations` permission list, which must name this app with payment and refund scopes), that sending both `payee.merchant_id` and `PayPal-Auth-Assertion` is accepted for a third-party-permission seller, and whether capture
and refund webhooks carry `payee.merchant_id` (if they do not, the site asks PayPal who owns the capture, as described above).

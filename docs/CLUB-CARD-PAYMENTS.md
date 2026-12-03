# Club card payments

Part 1 of 4 (#2093). A club's card payments go into the **local church's own** payment account, signed off by the church
treasurer. This part only connects and approves the account. It charges nothing and refunds nothing (checkout is #2094,
refunds #2095, Stripe #2096, PayPal #2102). Conference events keep using the conference Square account, unchanged.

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

## Token renewal

`renewDueClubPaymentTokens()` runs on every scheduled outbox sweep (`/api/internal/outbox/sweep`, job
`club-payment-token-renewal`). It renews up to 10 connections (and stops after about 30 seconds of work) whose access token has under 7 days left, replacing the stored
tokens only if the connection is still not disconnected. A failure is counted and tried again on the next sweep.

## Adding Stripe or PayPal

Implement `ClubPaymentProviderAdapter` (`modules/club-payments/provider.ts`), add it to `modules/club-payments/adapters.ts`, and
add its start and callback routes. The record (`ClubPaymentConnection`, with `provider` and the provider's own account and
location ids), the approval steps and the staff page do not change.

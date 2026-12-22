# Outside API keys

Keys that let a partner's system connect (#124, #237). Managed at **System management > Catalogs and settings > API
keys** (`/admin/api-keys`), by system administrators only. **No resource address is open yet**: a key can be issued, but
there is nothing to call with it until the endpoints are built (#238).

## What a key is

- `evk_<12 characters>_<secret>`. The first part (the prefix) is not secret and identifies the key in the list, logs
  and the audit log. Only a hash of the whole key is stored.
- One named partner, chosen events, chosen actions, and an expiry of at most 365 days. There is no all-events key.
  Events and actions cannot be edited: create a new key and revoke the old one.
- Actions: read events, read registrations, read check-ins, record check-ins. Non-health data only.
- Sent as `Authorization: Bearer <key>`. Each key may make 120 requests a minute.

## Create

Fill in the form and copy the key at once; it is shown only that time. Send it to the partner by a private channel,
never by ordinary email or a shared document.

## Rotate (planned change)

1. Press **Rotate**, choose how long the new key lasts and how long the old one keeps working (default 24 hours, at most
   168, never past its own expiry).
2. Send the partner the new key. Watch **Last used** on the new key to see that they switched.
3. The old key stops by itself at the end of the overlap; revoke it earlier if they have switched.

## Revoke (lost or exposed key)

Press **Revoke** on the key. It stops at once and cannot be restored. If it was rotated, check whether the old or new key
also needs revoking. Then create a new key if the partner still needs access. The audit log records who created, rotated
and revoked each key, and refused requests (a limited number per key).

## For route builders

Call `authenticateApiRequest(request, { capability, eventId })` from `modules/external-api/authenticate.ts` before reading
anything, return `apiAuthErrorResponse` when it refuses, and filter every query by the returned `eventId`.

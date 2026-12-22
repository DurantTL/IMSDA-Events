# Outside API, version 1

For a partner's system that reads an event's sign-ups and check-ins and sends check-ins in (#238, ADR 0010). It does not
create or change sign-ups, and it carries no health information. It works only with a key a system administrator issued
(`docs/EXTERNAL-API-KEYS.md`). All examples below are made up.

## Rules for every request

- HTTPS. Send `Authorization: Bearer <key>`.
- A key reaches only its own events. The event ID is shown beside the key at `/admin/api-keys`; give it to the partner.
- JSON both ways. Times are UTC in ISO 8601; `timezone` names the event's zone.
- Every answer has `x-correlation-id` (the request ID; quote it when asking for help), `Cache-Control: no-store`, and,
  once the key is accepted, `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` (seconds). The limit is
  120 requests a minute per key; a `429` also has `Retry-After`.
- Errors always look like this:

```json
{ "error": { "code": "API_KEY_NOT_ALLOWED", "message": "This API key is not allowed to do that.", "requestId": "req-example-1" } }
```

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | Bad query or body. |
| 401 | `API_KEY_INVALID` | Missing, wrong, expired or revoked key. |
| 403 | `API_KEY_NOT_ALLOWED` | The key lacks this action or event. |
| 404 | `NOT_FOUND` | Nothing with that ID in this event. |
| 409 | `CHECK_IN_NEEDS_DESK` | Send the person to the check-in desk. No reason is given. |
| 409 | `EVENT_ARCHIVED` | The event no longer takes changes. |
| 409 | `CHECK_IN_CONFLICT` | Send the same request again. |
| 429 | `API_RATE_LIMITED` | Too many requests, or too many bad keys from one address. Wait, then continue. |
| 500, 503 | `API_ERROR`, `API_UNAVAILABLE` | Try again later. |

## Lists

`limit` is 1 to 100 (default 50). Pass `nextCursor` back as `cursor` for the next page; `null` means the end. Order is by
internal ID, so new sign-ups can appear on any page: to pick up changes, read the whole list again.

## GET /api/v1/events/{eventId} (`events:read`)

An event that is not published yet still returns its name, dates and location. The schedule is empty until the event is published, and holds only published schedule blocks of the public page.

```json
{ "data": {
  "id": "evt_example", "slug": "example-retreat", "name": "Example Retreat",
  "startsAt": "2027-06-04T20:00:00.000Z", "endsAt": "2027-06-06T17:00:00.000Z",
  "timezone": "America/Chicago", "location": "Example Camp", "published": true,
  "schedule": [{ "heading": "Schedule", "rows": [
    { "day": "Friday", "time": "7:00 PM", "title": "Welcome", "location": "Lodge", "description": "" }
  ] }]
} }
```

## GET /api/v1/events/{eventId}/registrations (`registrations:read`)

Submitted, confirmed, waitlisted and cancelled sign-ups; drafts are never listed. Children are listed by name. An
attendee's `status` is their sign-up's status. These fields are all there is.

```json
{ "data": [{
  "id": "reg_example", "status": "CONFIRMED",
  "createdAt": "2027-04-01T15:00:00.000Z", "updatedAt": "2027-04-02T09:30:00.000Z",
  "registrantName": { "firstName": "Pat", "lastName": "Example" },
  "attendees": [{ "id": "att_example", "firstName": "Sam", "lastName": "Example", "attendeeType": "CHILD", "status": "CONFIRMED" }]
}], "nextCursor": null }
```

## GET /api/v1/events/{eventId}/check-ins (`checkins:read`)

Everyone who has been checked in, with their current state: `CHECKED_IN` or `UNDONE`.

```json
{ "data": [{ "attendeeId": "att_example", "state": "CHECKED_IN", "checkedInAt": "2027-06-04T21:05:00.000Z" }], "nextCursor": null }
```

## POST /api/v1/events/{eventId}/check-ins (`checkins:write`)

```json
{ "attendeeId": "att_example" }
```

`201` for a new check-in, `200` with `alreadyCheckedIn: true` for a repeat:

```json
{ "data": { "attendeeId": "att_example", "state": "CHECKED_IN", "checkedInAt": "2027-06-04T21:05:00.000Z", "alreadyCheckedIn": false } }
```

The check-in follows the desk's rules. Anyone the desk would stop or warn about, or whose check-in staff have undone,
gets `CHECK_IN_NEEDS_DESK`, and so does everyone on a club registration: clubs are checked in at the desk. There is no undo or check-out. Unlike a desk or station check-in, an API check-in takes no sealed
health copy at that moment; the copy taken at event start is unchanged.

## Records kept

Each check-in is in the audit log under the key that sent it. Reads are noted once per key, event and list every 15
minutes, and refused requests a limited number of times; answers are never logged.

## Not in this version

Webhooks, creating or changing sign-ups, and a promised notice period before a change or removal of this version.

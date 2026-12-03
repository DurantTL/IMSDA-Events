# Redesign coverage: #1577 dedicated check-in station

Rows for the #1596 coverage ledger (see `docs/REDESIGN-RELEASE-1.md`). Layout, styling and order only; the station's queue, payments, holds and permissions are unchanged.

| Page | Issue | Where it lives | What changed | Browser check (1280 / 390) | Not checked, and why |
|---|---|---|---|---|---|
| `/check-in-station` (active) | #1577 | Dedicated station, outside the workspace | Navy header band (eyebrow, station label, event, Online/Offline chip, outlined Stop station). Tablet and desktop: working card on the left, Saved on this device / Needs attention / Just checked in in a 300px right column. Under 900px: one column, working card first. "Who is here?" is a 2-column grid of large rows; held people on a coral edge, checked-in people on a green edge, saved on device dashed gold, needs attention coral | Run by the reviewer (see PR body) | The time of check-in is not shown on a checked-in row: the station has no time on those rows, and adding it would change data |
| `/check-in-station` (stopped, signing out, no station) | #1577 | Same page | Simple centred cards; text and links kept | Run by the reviewer | None |

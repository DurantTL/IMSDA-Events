# Redesign coverage: #1560 Area Coordinator numbers and Community health

Rows for the #1596 coverage ledger (see `docs/REDESIGN-RELEASE-1.md`).

| Page | Issue | Where it lives | What changed | Browser check (1280 / 390) | Not checked, and why |
|---|---|---|---|---|---|
| `/account/area-clubs/analytics` | #1560 | Club coordination, linked from Overview (Open area numbers) | New page: follow-ups outstanding in the coordinator's own area with definitions, how quickly Monthly Record reviews and Master Guide approvals are answered by month (median and slowest, chart and table), and a sortable, paged table of clubs with something outstanding (club name and counts only) | Not run in a browser by the implementer; guard and unit tests pass | Browser and mobile audit left to the reviewer and main session |
| `/admin/analytics/community` | #1560 | System › Reports › Public analytics tab, "Community health" view; linked from Public analytics | New page: club year selector, headline tiles with change from the year before, clubs registered year by year, event registrations by club type, year-over-year table, and by-ministry and by-district tables with retention | Not run in a browser by the implementer; guard and unit tests pass | Browser and mobile audit left to the reviewer and main session |
| `/account/area-clubs/overview` | #1560 | Club coordination › Overview | One link line to the new Area numbers page | Not run in a browser by the implementer | Browser check left to the reviewer |
| `/admin/analytics` | #1560 | System › Public analytics | One sentence with a link to Community health in the intro panel | Not run in a browser by the implementer | Browser check left to the reviewer |

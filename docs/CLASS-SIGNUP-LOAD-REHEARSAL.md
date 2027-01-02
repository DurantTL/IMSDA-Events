# Honors class sign-up load rehearsal (#1791)

A repeatable practice run of the rush when Honors class sign-up opens: many
club directors open their event page and pick classes at the same moment.
It runs through the real app (production build) against a local test
database with made-up clubs, people and classes, and removes them afterwards.
It refuses to run unless the database and the app are both on this machine.
Start the app against the same local test database.

## How to run it

```bash
npm run build
npm run start                          # with the CI placeholder secrets, see .github/workflows/ci.yml
npm run rehearse:class-signup-load     # in another terminal
```

Each director signs in, opens the event page, places each youth in one class
per session (trying the next class when one is full or at the club's limit,
and saving again when the app says to), then opens the page again. Both page
loads count toward the page times. Class waitlists are not part of the rush. Popular
classes get about three times the interest of the rest, so a few fill early.

Every size is a setting, so the same script can rehearse a bigger event such
as a union camporee:

| Setting | Default | What it means |
|---|---|---|
| `LOAD_DIRECTORS` | 50 | Directors signing in at once |
| `LOAD_YOUTH_PER_CLUB` | 10 | Youth each director places |
| `LOAD_SESSIONS` | 2 | Class sessions; each youth gets one class per session |
| `LOAD_CLASSES_PER_SESSION` | 12 | Classes in each session |
| `LOAD_SEAT_RATIO` | 1.1 | Seats per session divided by youth |
| `LOAD_PER_CLUB_LIMIT` | 3 | Per-club limit on the popular classes (0 for none) |
| `LOAD_START_SPREAD_MS` | 5000 | Directors start at random within this window |
| `LOAD_THINK_MS` | 0 | Pause between one director's saves (0 is harsher than real life) |
| `LOAD_PAGE_P95_MS` | 3000 | Pass mark: 95% of event page loads within this |
| `LOAD_SAVE_P95_MS` | 2000 | Pass mark: 95% of class saves within this |
| `LOAD_SAVE_AGAIN_PERCENT` | 5 | Pass mark: "please save again" answers as a share of saves |
| `LOAD_REPORT` | none | Also write the results to this JSON file |
| `LOAD_KEEP` | off | `1` leaves the made-up data in place |
| `LOAD_CLEANUP_ONLY` | off | `1` only removes data an earlier run left (after `LOAD_KEEP` or a crash) |

Ctrl+C during a run also removes its made-up data.

The defaults (50 directors, 10 youth each, two sessions) make about 1,000
class picks. That comes from roughly 40 Missouri clubs plus visiting clubs and
about 430 Pathfinders taking two honors each.

## Pass marks

Fixed, never adjustable:

- No class goes over its limit, no club goes over a class's per-club limit,
  nobody is enrolled twice or in two classes in one session, and the database
  holds exactly what every director was told was saved.
- No unexpected errors from the app.
- The rush reached the limits: at least one class filled, and a club reached a
  per-club limit when one is set (otherwise the run proved nothing).

Agreed by Caleb on December 1, 2026: event page loads 95% within 3 seconds,
class saves 95% within 2 seconds, and "please save again" on at most 5% of
saves. These are the script's defaults.

## Results, November 30, 2026

One 4-core cloud test machine ran the app, the database and the rehearsal
together, so times are slower than a dedicated server would give. Every run
placed every youth.

| Run (settings beyond the defaults) | Picks | Limits held | Page loads (median / 95%) | Saves (median / 95%) | "Save again" | Result |
|---|---|---|---|---|---|---|
| 50 directors, all at once (none) | 1,000 | Yes | 1.9 s / 3.6 s | 1.4 s / 2.2 s | 45% of saves | Fail |
| 50 directors, over one minute (`LOAD_START_SPREAD_MS=60000`) | 1,000 | Yes | 2.0 s / 3.2 s | 1.4 s / 2.2 s | 45% | Fail |
| 50 directors, over one minute, 3 s between saves (`LOAD_START_SPREAD_MS=60000 LOAD_THINK_MS=3000`) | 1,000 | Yes | 0.2 s / 2.7 s | 0.3 s / 1.3 s | 17% | Fail (save again only) |
| 100 directors, all at once (`LOAD_DIRECTORS=100`) | 2,000 | Yes | 3.5 s / 9.0 s | 3.0 s / 5.1 s | 43% | Fail |

What this means:

- **Class limits are safe.** In 2,000 picks under the heaviest load, no class
  went over its limit, no club passed a per-club limit, nobody was enrolled
  twice, and the app never returned an unexpected error.
- **Directors would often be asked to save again.** Saves for different
  classes get in each other's way, so the app gives up after four quiet tries
  and asks the director to save again. Nothing is lost, but it would be
  frustrating during the opening rush. Filed as #2071.
- **Page loads at 50 directors** missed the 3-second mark slightly (3.2 to
  3.6 s) when every director saved with no pause, and passed (2.7 s) with
  realistic pauses. The saves above are what kept the machine busy, so this is
  tracked with #2071 rather than separately.
- **Speed at 100 directors** was slow on this shared test machine. Re-run the
  100-director rehearsal after #2071 is fixed, ideally on a copy of the
  production server, before relying on it for a union camporee.

## Results, December 17, 2026 (event page speed, round 2)

Same 4-core test machine, 50 directors, `LOAD_THINK_MS=1500` (start spread left at the 5 s default), event page 95% within, in seconds. Each run is a separate rehearsal.

| App state | Before the formatter change | After it |
|---|---|---|
| Freshly started app, first run | 3.7, 3.9, 4.0 | 3.4, 3.3, 3.7, 3.5 |
| Same app, later runs | 2.9, 2.8, 2.9, 2.8 | 2.9, 2.8, 2.8 |

What this means:

- **The agreed 3 s mark is met on an app that has already been running, but only just, and it is missed on a freshly started app.** The first 50 page loads arrive together and wait while the app loads its code for the first time.
- **The date formatter change is too small to see in these numbers.** `calendarDateInEventTimeZone` built a new date formatter on every call and was the busiest of the app's own functions in a CPU profile (roughly 4% of the app's busy time). It now keeps one formatter per time zone. The runs above differ by less than their own spread.
- **Database connection pool size made no measurable difference** (Prisma's default, which is 9 or fewer here, against 25), so no pool setting was changed. The profile shows the app waiting on its one Node process, not on database connections.
- **Page size is not the limit.** The signed-in event page is about 173 KB uncompressed (the rehearsal now prints this); a single load takes about 90 ms when nothing else is running. The 3 s comes from 50 loads queuing for one process.
- **A second app process is the lever.** The app is one Node process using one core of a four-core server. `APP_PROCESSES` (docs/DEPLOY-DOCKER.md) runs more; it is off by default and a deployment decision for Caleb. Event page 95% within, in seconds, same machine and settings, run by `deploy/app-processes.mjs` (the load generator and database share the same four cores, so this understates a dedicated server):

| Setup | 50 directors, freshly started | 50 directors, later runs | 100 directors, later runs |
|---|---|---|---|
| 1 process | 3.7 to 4.0 | 2.8 to 2.9 | 4.8 to 5.7 |
| 2 processes | 2.8 to 3.1 | 1.6 to 1.8 | 3.4 to 4.3 |
| 3 processes | 3.0 | 1.5 to 1.7 | not run |

  Saves at 100 directors stayed near 2.3 to 2.5 s with either setup (the database is the limit there).
- **A warm-up after deploy was measured and not built.** One signed-in page load before the burst moved a freshly started app from about 3.7 s to about 3.35 s. Requests that are not signed in load none of the club page's code, so a deploy script cannot warm it without a real session.

## Results, January 1, 2027 (database library fix)

A CPU profile at 100 directors showed about a third of the app's busy time inside Prisma's client, rebuilding a
name-to-field map of the queried model on every single-record query (`Event` has about 290 fields). `postinstall` now
patches that step (`scripts/postinstall/patch-prisma-runtime.mjs`).

Same kind of 4-core test machine, running the app, database and rehearsal together. 95% within, in seconds (page /
save), each configuration run twice on a freshly started production build. No "save again" answers, no class over a
limit and no app errors in any run. "Together" is `LOAD_THINK_MS=0`; "paced" is `LOAD_THINK_MS=1500`.

| Run | Before | With the fix | With the fix and `APP_PROCESSES=2` |
|---|---|---|---|
| 50 directors, together | 2.9 to 3.2 / 1.8 to 1.9 | 1.4 to 2.0 / 1.3 | not run |
| 100 directors, together | 5.9 to 6.1 / 3.5 to 3.6 | 2.9 to 4.5 / 2.6 | 2.4 to 3.4 / 2.2 to 2.3 |
| 100 directors, paced | 5.1 to 6.8 / 3.0 to 3.1 | 4.1 to 4.5 / 2.3 | 2.6 to 3.6 / 1.8 to 2.0 |

- **The agreed marks are now met at 50 directors** saving together, with one app process.
- **At 100 directors one process does not meet them:** saves take 2.3 to 2.6 s, against a 2 s mark. With
  `APP_PROCESSES=2` (docs/DEPLOY-DOCKER.md), only the paced run on a warmed-up app passes both marks.

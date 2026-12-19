# Visual check

A real-browser job that opens about 40 key pages at 1280 and 390 px wide, signed in as the right role on the seeded
database, takes a picture of each and compares it with a saved one (#1774). It catches a change nobody planned: a color
that moved, a title that repeats, a button that changed size. It adds to the mobile layout audit and the journeys; it does
not replace them.

- The page list is one file: `scripts/visual/pages.ts` (a name, a path and a signed-in role for each).
- The saved pictures ("baselines") are in `tests/visual/baselines/<width>/<name>.png`.
- The runner is `scripts/verify-visual.ts`; the CI job is `.github/workflows/visual-check.yml` ("Visual check").
- The `visual-update` label on a pull request takes new baselines and commits them to its branch
  (`.github/workflows/visual-update-label.yml`, see "Change a look on purpose").
- It reports without blocking until it has had one week of green runs on `main`; then Caleb can make it a required check.

## Why two runs give the same pictures

- **Fixed clock.** Every part of the run believes it is 2026-09-10 15:00 UTC (`VISUAL_FIXED_NOW`): the seed, the build, the
  app, the script (`scripts/support/fixed-clock.cjs`) and the browser. For the seed, build and script, time still moves forward,
  so timers work; the app server the script starts has a frozen clock (`VISUAL_CLOCK_FROZEN=1`), so "minutes ago" text cannot
  drift with the length of a run.
- **Database times.** A database default (`now()`) ignores that clock, so the script moves every such time back to the fixed
  time after it writes its few synthetic rows (`scripts/support/visual-fixture.ts`). This **rewrites times on the database it
  runs against**: use a freshly seeded throwaway local database. It refuses anything that is not local and seeded.
- **Fine pointer.** The browser has no touch emulation, so it reports a fine pointer at 390 px as well. With touch on, newer Chrome
  builds report a coarse pointer and the 16px text-field rule in `app/globals.css` changes every form page.
- **Calm page.** Motion is off, the caret is hidden, fonts and the loading screen are waited out, and a picture is retaken until
  two in a row are identical. Anything random on a page (a QR code, a token) is painted over with a `mask` in the page list.

## Run it locally

Use a fresh local database. The fixed clock is set for each command (an absolute path, so it also works from other folders),
never for `npm ci` or `npm i`.

```
export VISUAL_FIXED_NOW=2026-09-10T15:00:00Z
export CLOCK="--require $PWD/scripts/support/fixed-clock.cjs"
NODE_OPTIONS="$CLOCK" npm run db:deploy
NODE_OPTIONS="$CLOCK" npm run db:seed
for sync in club-forms lodging form-templates event-content; do NODE_OPTIONS="$CLOCK" npm run $sync:sync; done
NODE_OPTIONS="--max-old-space-size=8192 $CLOCK" npm run build
npm i --no-save playwright-core@1.56.1
NODE_OPTIONS="$CLOCK" VISUAL_BROWSER=/usr/bin/google-chrome npm run test:visual
```

`next start` refuses to start in production mode without these fictitious values, so export them too (they are the same ones
the "Compare the pages with the saved pictures" step sets in `.github/workflows/visual-check.yml`; copy them from there):
`MANAGE_LINK_DERIVATION_SECRET`, `ATTENDEE_PASS_SIGNING_SECRET`, `RATE_LIMIT_HASH_SECRET`, `OUTBOX_SWEEP_TOKEN`,
`SECRET_ENCRYPTION_KEY`, `ACCOUNT_EMAIL_SENDER_ADDRESS` and `RESEND_API_KEY`.

It starts the built app itself on port 3100 (set `VISUAL_BASE_URL` to use one that is already running with the same clock: `VISUAL_FIXED_NOW`, the preload and `VISUAL_CLOCK_FROZEN=1`).
`npm run test:visual -- --only=club,area` runs the pages whose name contains one of those words.
The browser version is written to `report.json` and the job summary, so a runner image update is easy to spot.
The pages run without the browser's Web Install API (`navigator.install`) and its older install prompt event, so the
Home Screen install card on the account overview and staff Home looks the same on every Chrome build.
A failure writes `<name>@<width>-before.png`, `-after.png` and `-diff.png` and `report.json` to `VISUAL_OUT_DIR`
(default: a temp folder), and a table to the job summary in CI.

A page fails when its picture has a different size, or more than 0.1% of its pixels differ (a per-pixel threshold of 0.1,
anti-aliasing ignored). Both numbers are constants at the top of `scripts/visual/compare.ts`.

## Change a look on purpose

1. Make the change. The job fails and shows before, after and difference pictures (artifact `visual-diffs`).
2. Look at the "after" pictures. The reviewer looks at them too: the pictures are the review.
3. Replace the baselines, then commit them with the change:
   - **Best:** add the `visual-update` label to the pull request (below). CI takes the new pictures and commits them to the
     branch for you.
   - By hand: run the workflow (Actions, "Visual check", Run workflow on your branch, `update` ticked) and download the
     `visual-baselines` artifact into `tests/visual/baselines`.
   - Or copy the "after" pictures from the `visual-diffs` artifact over the baselines.
   - Locally: `npm run test:visual -- --update`.

### The `visual-update` label

Adding the `visual-update` label to a pull request refreshes its baselines with no downloading or copying
(`.github/workflows/visual-update-label.yml`):

1. The visual check runs in update mode on the pull request's head commit and uploads the pictures (`visual-baselines`).
2. A small job commits them to the pull request's branch as "Refresh the visual check's pictures (visual-update label)". Only
   this job can write to the repository, and it runs no code from the branch.
3. It starts "CI" and "Visual check" on the new commit by hand, because a push made by a workflow starts no runs by itself. CI
   holds the required checks, so the pull request can still be merged; the visual check shows green.
4. It removes the label again. The label is a button, not a setting: later pushes are compared with these pictures as usual,
   and adding the label again takes new ones.

The review stays the same: the new pictures show in the pull request's changed files as a before and after image diff, and
the reviewer looks at them there.

- Update the branch from `main` before adding the label, so the pictures include any look that `main` changed since.
- If someone pushes to the branch while the pictures are taken (about 20 minutes), nothing is committed, because the pictures
  are of an older commit. Add the label again.
- If the pictures already match, nothing is committed.
- Pull requests from forks are skipped, because their branch can't be written to. Use one of the other routes there.
- The job summary of the "Visual update (label)" run lists the pictures it changed.

Baselines are made by CI's Linux Chrome. A picture made on another system or another Chrome build can differ in text
rendering by more than the tolerance, so a local run may fail pages you did not touch; commit CI's pictures, not local ones.
`--update` also deletes the baselines of pages no longer in the list.

## Add a page

Add one entry to `scripts/visual/pages.ts` (name: lower case letters, digits and dashes), give it an `expectText` that only
the real page shows, and update the baselines. The check fails a page that shows sign-in, a 404 or an error.

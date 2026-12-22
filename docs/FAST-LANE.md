# Fast lane for urgent fixes

For a small fix that should reach the live site today (owner decision, December 22, 2026).

## Mark it

Start the pull request title with `[urgent]` when you open it. If you add it to
the title later, it takes effect at the next push.

## What runs before the merge

Lint, types, the design system check, all unit tests and the production build:
the required `npm run verify` check, about 8 minutes when runners are free.

Skipped: the two database script jobs, the HTTP scripts, and the club and event
browser journeys. GitHub shows them as skipped, which the required checks accept.

The other browser checks (translation, walkthroughs, visual, privacy) still
start when their files change. They are not required, so don't wait for them.

## What is allowed in

Only screens (`components/`, `app/` pages and styles, `public/`), help and
setup-help text, event info cards and a few display helpers, in at most 10 files
and 400 lines (tests and docs not counted). The list is in
`scripts/ci/fast-lane.mjs`. Anything else gets the normal checks, whatever its
title, and so does any file whose name points at money, health, youth or consent
information, sign-in, access or privacy. The check log names the file and the
reason ("Fast lane refused").

A change to screens and docs only already skips the database, HTTP and journey
jobs, with or without `[urgent]`. That rule is older than the fast lane and is
unchanged.

The list goes by file path, so the person merging still reads the change.

## Deploy right away

1. Merge the pull request.
2. On the server, as root, run `imsda-deploy`. It pulls `main` and waits up to
   20 minutes for the new image, then switches without stopping the site.

`imsda-deploy` deploys everything on `main`, including other merged changes that
were waiting for the night window. Check for steps they need first.

Without step 2 the fix goes out in the normal midnight to 5 AM window.

## The full set afterwards

Merging an `[urgent]` pull request starts the full CI run on `main` (so does
merging a code change whose database scripts never passed). It takes
about 15 minutes when runners are free, and longer while pull requests are
queued, because it shares their lanes, so the fix can be live before it finishes.

If it fails, GitHub opens an issue called "Full checks failed on main". Either
fix forward with another pull request, or roll back (see "Rollback" in
`docs/DEPLOY-DOCKER.md`, and stop the autodeploy timer first). The nightly
deploy does not check test results, so fix or revert `main` before midnight.

## Runner lanes

GitHub runs only so many jobs at once for one account and has no priorities. So
each long pull request job sits in a lane (`pr-lane-*` in the workflows) that
runs one job at a time across all pull requests; the rest wait in line. This
leaves runners free for the image build on `main`, and each merge builds its own
image without waiting for the one before. Urgent pull requests have their own
lanes, so they don't wait behind ordinary ones.

The cost: with several pull requests open, each one's checks take longer. If the
account's limit is raised, lanes can be doubled.

## Installing a changed deploy script

`/usr/local/bin/imsda-deploy` is a copy. When `deploy/xcloud/deploy.sh` changes,
run this once on the server as root, after a deploy has pulled the change:

```
install -m 755 /var/www/events.imsda.org/deploy/xcloud/deploy.sh /usr/local/bin/imsda-deploy
```

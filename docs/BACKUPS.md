# Backups: nightly dumps to Cloudflare R2, with status in the app

This is the production runbook for the manually started deployment
(`/root/manual-deploy.sh`, image `ghcr.io/duranttl/imsda-events:<sha>`, Postgres
in its own container). The Compose `backup` service described in
`DEPLOY-DOCKER.md` runs the same scripts for the all-in-one stack.

> **Message files (#845).** Email attachments and pictures staff upload are stored in
> `ASSET_STORAGE_DIR/message-files/<eventId>/`, inside the `imsda_events_assets` volume,
> so the nightly assets archive includes them. See "Message files" in `DEPLOY-DOCKER.md`
> for the per-event quota and the cleanup sweep.

> **Club money receipts (#1693).** Photos and PDFs of paper receipts that a club's director or deputy
> attaches to ledger lines are stored in `ASSET_STORAGE_DIR/club-ledger-receipts/<clubId>/`, in the same
> volume, so the nightly assets archive includes them. See `docs/CLUB-LEDGER-RECEIPTS.md`.

> **Club documents (#1708).** Files a club's director or deputy uploads to the club's optional document store
> (bylaws, budgets, plans) are stored in `ASSET_STORAGE_DIR/club-documents/<clubId>/`, in the same
> volume, so the nightly assets archive includes them. They are kept until the club deletes them (nothing expires them),
> so this folder grows with use, up to 100 MB for each club. A file a club deletes can remain in backups until those
> expire. See `docs/CLUB-DOCUMENTS.md`.

## Production backups: xCloud to R2, checked read-only by the app (#1412)

In production the backups are **not** made by the app. xCloud makes them and
sends them to a Cloudflare R2 bucket. The `imsda-backup` helper described
below is the app's own optional backup tool; if it is not running, the System
report says "the app's own backup helper is not in use" for its two rows. That
is normal, not a failure.

The app can look in the R2 bucket and show how fresh the backups are. It can
only **list** the files (names, dates and sizes). It never downloads, writes or
deletes anything, and the key you create below cannot do those things either.
On **/admin/system-report** (Jobs section) you get:

- **Newest database backup**: its date (UTC) and size. It turns to
  "needs attention" if the newest one is more than 26 hours old, or none is
  found.
- **Newest files backup**: its date and size, for information only.

The app never shows the bucket name, folder, file names or keys on the page,
only a label such as "Database dump (.sql.gz)". Until the settings below are
added, both rows say "Backups are managed outside the app; connect read-only R2
to check them." That is a neutral note, not a warning.

### Create the read-only key and give it to the app (Caleb)

The click-by-click steps (the read-only R2 token in Cloudflare, then the four
settings in xCloud) live in one place: the `r2-backup-read` entry in
`modules/setup-help/system-setup-steps.ts`. The same steps show in the app, on
**System report** → Background jobs, under the **Newest database backup** row's
**How to set this up** panel, so they are not repeated here.

The four required settings are `BACKUP_R2_READ_ACCOUNT_ID`,
`BACKUP_R2_READ_ACCESS_KEY_ID`, `BACKUP_R2_READ_SECRET_ACCESS_KEY` and
`BACKUP_R2_READ_BUCKET`.

Optional:

```
BACKUP_R2_READ_PREFIX=<folder in the bucket, e.g. events.imsda.org/>
BACKUP_R2_READ_DATABASE_PATTERNS=
BACKUP_R2_READ_FILES_PATTERNS=
```

Leave the two pattern lines blank to use the defaults. The database default is
`*.sql,*.sql.gz,*.sql.zst,*.dump,*.dump.gz` and the files default is
`*.tar,*.tar.gz,*.tgz,*.zip,*.tar.zst`.

If the bucket holds more than about 10,000 files, the app reads only the first
10 pages and the System report says the listing was cut short (state "watch",
not a warning to health). Set `BACKUP_R2_READ_PREFIX` to the folder with the
database dumps to fix that.

The patterns are matched against each file's name (the last part of its path),
ignoring capital letters, and `*` is the only wildcard. If xCloud names its
backups differently (for example `.sql.bz2`), add the pattern here.

All four required settings must be set together. If only some are set, the
System report says which names are missing (never the values).

Then **redeploy** the site so the container picks up the new environment (a
plain restart of the old container does not re-read it).

### Check it worked

1. Open **/admin/system-report** and find **Newest database backup** and
   **Newest files backup** in the Jobs section. The
   answer is cached for 10 minutes (1 minute after a failure), so wait a moment
   if you just changed something.
2. A fresh database backup shows its date and size with a green "OK".
3. The detailed `/api/health` answer (token or administrator sign-in) shows the
   same under `offsiteBackups` and `services.offsiteBackups` (`services.backups` is the app's own helper). A stale or missing
   database backup makes it `degraded` (still HTTP 200). A failed R2 read is
   shown as `error` but does not make it `degraded`. A listing cut short (more
   than 10,000 objects under the prefix) with no fresh dump seen shows `partial`
   and does not make it `degraded` either; set `BACKUP_R2_READ_PREFIX` to the
   database folder to fix it.
4. If a row says "R2 refused the read-only key", the key or Account ID is wrong,
   or the key was not given access to that bucket. If it says "could not reach
   R2" or "timed out", try again in a minute.

## What runs

A small second container, **`imsda-backup`**, started next to the app and the
`imsda-outbox-sweeper`. Once a day at `BACKUP_AT_HOUR` (UTC, default `8`, which
is 3 a.m. US Central during daylight saving time and 2 a.m. in winter; it waits
for that hour rather than running when the container starts) it:

1. `pg-backup.sh`: prunes local dumps older than `BACKUP_RETENTION_DAYS` (14)
   and any stale `*.partial` files, then `pg_dump` (custom format) to the local
   `imsda_events_backups` volume, then copies the dump to R2. A half-written
   file is removed if the run dies.
2. `assets-backup.sh`: prunes the same way, archives the `imsda_events_assets`
   volume (mounted **read-only**), checks the archive reads back, then copies it
   to R2. It fails if the volume is not mounted, or is empty
   (`BACKUP_REQUIRE_ASSETS=true`, the image default), instead of "backing up
   nothing".
   Retention always keeps the newest 3 dumps and 3 archives (`BACKUP_KEEP_MIN`),
   however old, so a long outage cannot delete the last good backups.
3. `record-status.sh`: writes one status row (see below). With
   `BACKUP_REQUIRE_OFFSITE=true` (the image default) a run whose off-site copy
   was skipped or failed is recorded as off-site failed.
4. Every 7th run (`BACKUP_VERIFY_EVERY`, starting with the first), runs
   `pg-restore-verify.sh` and records the result. The rehearsal starts a
   **private, temporary PostgreSQL inside the backup container** (unix socket
   only, no network, in a temp directory), restores the newest local dump into
   it, checks row counts on `Registration`, `RegistrationAttendee`, `Payment`
   and `Person`, then stops it and deletes the directory. The production
   database server is not touched: no `CREATEDB` privilege is needed and no
   load or disk is added there. While it runs, the backup container uses
   temporary disk of about the restored (uncompressed) database size under
   `/tmp`, and roughly 100-200 MB of RAM; both are released afterwards.
   **Shared-disk risk:** `/tmp` inside the container lives on the same disk as
   Docker's other data (and the backup volume). Before starting, the script
   checks free space against about 6 times the dump size plus 512 MB
   (`RESTORE_HEADROOM_MB`) and refuses with a clear message instead of filling
   the disk; that failure is recorded as a failed rehearsal. If the disk is
   tight, mount a roomier path and set `RESTORE_TMP_DIR` to it. Leftover
   `restore-check.*` directories from an interrupted run are removed at the
   next start. It also fails the rehearsal if the restored `Registration` or
   `Person` table has 0 rows (`REHEARSAL_ALLOW_EMPTY=true` only for a fresh
   development database). Every `PG*` variable (host, hostaddr, port, service,
   password file and so on) is cleared before the private server starts, so it
   cannot be pointed at production by accident; a non-public `search_path` from
   `PGOPTIONS` is kept for the restore checks. The server runs as the
   `postgres` user via `gosu` or `su-exec`; if the container is root and
   neither exists, the rehearsal fails with an explicit error.
   (`RESTORE_MODE=server` keeps the old create-a-scratch-database-on-the-server
   behavior for the Compose development stack only.)

A failed off-site copy never stops the local backup, and a failed backup or
rehearsal never stops the next night's run; both are recorded and logged.

### Why a small dedicated image

The scheduler needs `pg_dump` 16 (it refuses to dump a server newer than
itself), an S3 client for R2, and the scripts. The production server has no
checkout of this repository (the app image is built by GitHub), so mounting the
scripts from the repo is not possible without adding a manual copy step that
drifts. `scripts/backup/Dockerfile` builds `postgres:16-alpine` + `aws-cli` +
the scripts, and the existing image workflow publishes it as
`ghcr.io/duranttl/imsda-events-backup:<sha>` with each daily app image build, so it is
versioned and rolled back exactly like the app. It holds no secrets.

## Where the status goes

A table, `BackupRun` (additive migration `20261014100000_backup_run`). The
scheduler writes it with `psql` using the same database connection settings the
dumps use; the app reads it with Prisma. A table was chosen over a status file
because the backup container and the app share no volume (the app only mounts
the assets volume, and giving it a writable shared path is an extra moving part
and an extra thing to forget), while both already reach the database. It is
also queryable and keeps history.

Each row: `kind` (`BACKUP` or `REHEARSAL`), `startedAt`, `finishedAt`, `ok`,
`dumpBytes`, `assetsBytes`, `offsiteOk` (null when no off-site copy is
configured). No file names, paths, row contents or credentials.

The detailed `/api/health` (bearer token or system admin only, #1400; the public
answer has no backup fields) shows only a small `backups` block (and
`services.backups`):

| Field | Meaning |
| --- | --- |
| `status` | `ok`, `failing` (latest run failed, a success is still recent), `stale`, `never` (nothing recorded yet, within 36 hours of the table being created) |
| `stale` | `true` after 36 hours without a successful backup |
| `needsAttention` | `true` for anything below |
| `lastSuccessAt` | newest successful backup |
| `lastRehearsalAt` | newest restore rehearsal |

Health `status` becomes **`degraded`**, still HTTP 200, when any of these hold:
no successful backup for 36 hours; the latest run failed; the latest off-site
copy failed (or was skipped while `BACKUP_REQUIRE_OFFSITE=true`), or copies that
once worked have stopped for 36 hours; the latest rehearsal failed; or no
rehearsal has succeeded for 8 days. Only a database failure returns 503, so a
missing backup never takes the app out of rotation.

`never` is not degraded for the first 36 hours after the table is created (the
`_prisma_migrations` finish time of `20261014100000_backup_run` is the anchor),
so a fresh deployment is not unhealthy before its first night. After that, with
nothing recorded, it is `stale` and degraded: a backup container that was never
started cannot stay green.

Sizes, the off-site result and the rehearsal result are kept out of the public
endpoint. They are read by the server function `getBackupStatus()`
(`modules/operations/backup-status-repository.ts`) for the System readiness page
(#870) once it exists.

## One-time human steps

### 1. Create the R2 bucket and a bucket-scoped token

In the Cloudflare dashboard, under R2:

1. Create a bucket (for example `imsda-events-backups`). Keep it private; do
   not enable public access or a custom domain.
2. **R2 > Manage API tokens > Create API token.** Permission **Object Read &
   Write**, **Specify bucket** and pick only this bucket. (Do not use an
   account-wide token.) Copy the Access Key ID and Secret Access Key now; the
   secret is shown once. The account id is on the R2 overview page.
3. **Lifecycle rule** on the bucket: delete objects after N days. 90 days is
   suggested; **a human decides the number**. Local copies are separate (14
   days). Set the rule on prefix `imsda-events/` if the bucket is shared.

Use a token for backups only. The encryption key does **not** go in this
bucket or under this token (see below).

### 2. Create the server env file

`/home/u_events/.xcloud/.env.backup`, mode `600`, owned by the deploy user.
This is the only place the secrets live; never commit it or paste it in chat.

```
# Database connection for pg_dump / psql. Copy host, port, database, user and
# password from DATABASE_URL in /home/u_events/.xcloud/.env.dburl; do not guess
# the host. Use a role that can read every table and insert into "BackupRun"
# (the app's own role works). No CREATEDB is needed: the rehearsal uses a
# private temporary server inside the backup container.
PGHOST=<host from DATABASE_URL>
PGPORT=<port from DATABASE_URL>
PGUSER=<database user>
PGPASSWORD=<database password>
PGDATABASE=<database name>

# Cloudflare R2 (S3 API at https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com)
R2_ACCOUNT_ID=<cloudflare account id>
R2_ACCESS_KEY_ID=<bucket-scoped token access key id>
R2_SECRET_ACCESS_KEY=<bucket-scoped token secret>
R2_BUCKET=<bucket name>
# R2_PREFIX=imsda-events        # optional key prefix, this is the default

BACKUP_RETENTION_DAYS=14        # human approves
BACKUP_VERIFY_EVERY=7
# BACKUP_AT_HOUR=8              # UTC hour; 8 = 3 a.m. Central (CDT)
# The image already sets BACKUP_REQUIRE_OFFSITE=true and BACKUP_REQUIRE_ASSETS=true.
```

If `DATABASE_URL` ends with `?schema=<name>` and the name is not `public`, also
add `PGOPTIONS=-c search_path=<name>` so `pg_dump` and the status insert find
the right schema (psql cannot take the `?schema=` query itself).

Use separate plain `KEY=value` lines (no quotes, no `export`), as for `docker
--env-file`. The
default off-site command (`offsite-r2.sh`) is baked into the image and reads the
`R2_*` names above; do not set `BACKUP_OFFSITE_COMMAND` unless you are
replacing it.

Check the server's Postgres major version matches the image's client (16):
`docker exec postgresql-postgresql_9kgaw_239292 postgres --version`.

### 3. Start the container

The image is published as `ghcr.io/duranttl/imsda-events-backup:<sha>` by the
Docker image workflow (same sha as the app image you deployed; it is also
tagged `:main`).

**One-time, owner only: make the package pullable.** GitHub creates a new
container package as **private**. It contains no secrets (only PostgreSQL
client tools, the AWS CLI and these scripts), so either set it public, as was
done for the app image, or log in on the server.

*Option A, make it public (matches the app image):*

1. On GitHub, open the `DurantTL` profile (or the owning organisation), then the
   **Packages** tab, then **imsda-events-backup**. It appears after the first
   successful run of the "Docker image" workflow on `main`.
2. Click **Package settings** (right-hand sidebar).
3. Scroll to **Danger Zone**, click **Change visibility**, choose **Public**,
   type the package name to confirm, and click **I understand the consequences,
   change package visibility**.

*Option B, keep it private:* in the same **Package settings**, under **Manage
Actions access** or **Invite teams or people**, make sure the repository/account
used on the server has Read access, then on the server run
`docker login ghcr.io -u <github user>` with a personal access token that has
`read:packages`.

```bash
SHA=<commit sha>
docker pull ghcr.io/duranttl/imsda-events-backup:$SHA
docker volume create imsda_events_backups

docker rm -f -v imsda-backup 2>/dev/null
docker run -d --name imsda-backup --restart unless-stopped \
  --network postgresql_9kgaw_239292_xcloud-network \
  --env-file /home/u_events/.xcloud/.env.backup \
  -v imsda_events_assets:/assets:ro \
  -v imsda_events_backups:/backups \
  ghcr.io/duranttl/imsda-events-backup:$SHA
```

The migration that creates `BackupRun` must be applied before the first run
completes (it is part of the normal app deploy). Add the same `docker run`
to `/root/manual-deploy.sh` beside the sweeper so a redeploy keeps it running.
Upgrading the backup image is the same two lines with a new `$SHA`; the
volume (and its history) is untouched.

To back up right now instead of waiting for the scheduled hour, run a one-off
container (no `--name`, no `--restart`; it exits when done, with a non-zero
status if the backup, the off-site copy or the rehearsal failed). **It also runs a
restore rehearsal**, so allow a few minutes and the temporary disk described
above:

```bash
docker run --rm \
  --network postgresql_9kgaw_239292_xcloud-network \
  --env-file /home/u_events/.xcloud/.env.backup \
  -e BACKUP_RUN_ONCE=1 \
  -v imsda_events_assets:/assets:ro \
  -v imsda_events_backups:/backups \
  ghcr.io/duranttl/imsda-events-backup:$SHA
```

### 4. Verify

```bash
docker logs imsda-backup 2>&1 | tail -30
```

Expect `[backup] wrote ...`, `[offsite-r2] uploaded imsda-events/imsda-events-<stamp>.dump`,
`[asset-backup] ...`, then `restore rehearsal succeeded`. Then:

1. The container waits for `BACKUP_AT_HOUR`, so right after starting it nothing
   is recorded yet. Run the one-off "back up right now" command above to get
   a first run immediately.
2. read the detailed health answer (token from the running container, sent on stdin; a missing or wrong token only returns the public answer, which has no `backups` block):
   `T="$(docker exec xcloud-site-239298-app-1 printenv OUTBOX_SWEEP_TOKEN)"; printf 'Authorization: Bearer %s\n' "$T" | curl -s -H @- http://127.0.0.1:8100/api/health`, and check that `backups.status` is
   `ok`, `backups.needsAttention` is `false`, and `backups.lastSuccessAt` and
   `backups.lastRehearsalAt` are set. (`backups.status` of `never` means no run
   has been recorded: the container is not running, cannot reach the database,
   or the migration has not been applied; look in `docker logs` for `could not
   record status`. A `needsAttention` of `true` with otherwise-fresh times
   usually means the off-site copy failed: look for `OFF-SITE COPY FAILED`.
   The detail, including sizes and the off-site result, is on the System
   readiness page (#870) once it exists.)
3. In the Cloudflare dashboard, confirm both the `.dump` and `.tar.gz` objects
   are in the bucket under `imsda-events/`.
4. Confirm the lifecycle rule is saved.

## Weekly rehearsal

The scheduler restores the newest local dump into a private temporary
PostgreSQL inside the backup container (see "What runs"; the production server
is never used) every 7th run and records the result. Weekly, a human:

1. Reads `/api/health` (the same token-from-the-container command as above): `backups.needsAttention` is `false` and
   `backups.lastRehearsalAt` is within about 8 days (health turns `degraded` after 8
   days without a successful rehearsal).
2. `docker logs imsda-backup 2>&1 | grep restore-verify` shows row counts for
   `Registration`, `RegistrationAttendee`, `Payment` and `Person` that look
   plausible.
3. Once a quarter, restore from **R2** (not the local copy) using the steps below
   on a scratch database, to prove the off-site files themselves are usable.

## Practice runs (#2048)

A restore drill (#1792) and a load rehearsal (#1791) are run by a person. When one finishes, report it to the app
with one line on the server, so the result appears in the Discord alert channel (the **Practice runs** switch on
Platform settings) and the System report. Use `passed` or `failed` for `result`. The outcome is `SUCCEEDED` for a
pass and `FAILED` for a fail. `minutes` and the counts are whole numbers and are all optional. Never put a name, a
path or an address in one.

```bash
# Restore drill: minutes taken, checks run, checks that failed
imsda-heartbeat server-restore-drill SUCCEEDED result=passed minutes=42 checks=12 failed=0
imsda-heartbeat server-restore-drill FAILED result=failed minutes=42 checks=12 failed=2

# Load rehearsal: minutes it ran, requests sent, requests that failed
imsda-heartbeat server-load-rehearsal SUCCEEDED result=passed minutes=15 requests=5000 failed=0
imsda-heartbeat server-load-rehearsal FAILED result=failed minutes=15 requests=5000 failed=120
```

The pre-deploy database copy (#1790) reports itself from `deploy/xcloud/deploy.sh`
(`server-predeploy-backup`: `copied`, `skipped` or `failed`, with the short version id). The nightly backup and the
weekly automatic restore check are read from the status rows the backup container already records, so they need
no extra command.

## Restoring from R2

Do this only for a real recovery or a drill on a scratch database. Restoring
over production is a human decision.

```bash
# Fetch the files into a scratch folder on the server (uses the same env file).
mkdir -p /root/restore && cd /root/restore
docker run --rm --env-file /home/u_events/.xcloud/.env.backup \
  -v /root/restore:/restore --entrypoint sh \
  ghcr.io/duranttl/imsda-events-backup:main -c '
    export AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION=auto
    EP="https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com"
    aws s3 ls "s3://$R2_BUCKET/${R2_PREFIX:-imsda-events}/" --endpoint-url "$EP"
    aws s3 cp "s3://$R2_BUCKET/${R2_PREFIX:-imsda-events}/imsda-events-<stamp>.dump" /restore/ --endpoint-url "$EP"
    aws s3 cp "s3://$R2_BUCKET/${R2_PREFIX:-imsda-events}/imsda-assets-<stamp>.tar.gz" /restore/ --endpoint-url "$EP"'
```

Pick a database dump and an assets archive from the same night. Then, with the
app stopped:

```bash
docker stop <app container> imsda-outbox-sweeper
# Database (into the live database; for a drill, create a scratch database and
# change --dbname instead):
docker run --rm --env-file /home/u_events/.xcloud/.env.backup \
  --network postgresql_9kgaw_239292_xcloud-network \
  -v /root/restore:/restore:ro --entrypoint sh \
  ghcr.io/duranttl/imsda-events-backup:main -c \
  'pg_restore --dbname="$PGDATABASE" --clean --if-exists --no-owner --no-privileges /restore/imsda-events-<stamp>.dump'
# Uploaded files:
docker run --rm -v imsda_events_assets:/assets -v /root/restore:/restore:ro \
  --entrypoint sh ghcr.io/duranttl/imsda-events-backup:main -c \
  'find /assets -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar -xzf /restore/imsda-assets-<stamp>.tar.gz -C /assets && chown -R 1000:1000 /assets'
```

The last step hands the restored files to uid 1000, the app container's `node`
user (#1798). An archive made while the app still ran as root restores files
owned by root, which the app refuses to start on.

Restart the app and sweeper, then check `/api/health` and a few registrations.
Delete `/root/restore` afterwards; it holds personal data.

Encrypted fields in the restored data can only be read with the original
`SECRET_ENCRYPTION_KEY` (below).

## Pre-deploy copies (#1790)

Every deploy now takes a copy of the database **before any migration runs**.
If the copy fails, the deploy stops and the live version keeps running. It is
the quickest way back if a release or its database change goes wrong.

**Where it runs.** `deploy/xcloud/deploy.sh` (`imsda-deploy`, used by the
night timer) and `scripts/manual-deploy.sh` both run
`scripts/backup/pre-deploy-backup.sh` in the backup image of the commit being
deployed (`ghcr.io/duranttl/imsda-events-backup:<sha>`), right after the images
are pulled and before the preparation container or the new app can migrate.
It uses the same env file (`/home/u_events/.xcloud/.env.backup`), database
network and `imsda_events_backups` volume as the nightly helper, so that file
must exist before the new deploy script is installed (see "One-time human
steps" above, step 2). Without it the deploy stops with "No database copy was
taken".

**Name.** `imsda-predeploy-<UTC date>T<UTC time>Z-<first 12 characters of the
commit>.pgdump`, for example `imsda-predeploy-20261116T060512Z-1a2b3c4d5e6f.pgdump`.
The ending is `.pgdump`, not `.dump`, on purpose: the nightly pruning, the
weekly rehearsal and the System report's R2 check all look for `*.dump`, so a
pre-deploy copy never counts as the newest nightly backup.

**Protection.** The same as the nightly dumps:

- written to `/backups/pre-deploy/` in the `imsda_events_backups` volume
  (owner-only file, root-only volume), after `pg_restore --list` has read it
  back and it is at least 1 KB;
- then copied to the same R2 bucket with the same bucket-scoped token
  (`offsite-r2.sh`), under `<R2_PREFIX>/pre-deploy/` (default
  `imsda-events/pre-deploy/`). The backup image requires the off-site copy
  (`BACKUP_REQUIRE_OFFSITE=true`), so a failed upload also stops the deploy.
- The encryption key is never in it, as for every backup (below).

**How long they are kept.** 14 days (Caleb, November 15, 2026). Each run
deletes older pre-deploy copies, locally and in R2 (by the date in the name),
but always keeps the newest 3 however old, like the nightly dumps. Change the
number with `PREDEPLOY_RETENTION_DAYS` in `.env.backup`. If the R2 clean-up
fails, the deploy carries on and the log says "could not prune old pre-deploy
copies in R2"; remove those by hand with `aws s3 rm` (same command shape as in
"Restoring from R2"). Each copy is about the size of a nightly dump, so the
local volume holds roughly 14 extra dumps when deploys happen every night.

**Logs.** `journalctl -u imsda-autodeploy.service | grep pre-deploy-backup`
shows each copy's name and size, or why it failed. No credential is printed.

**In an emergency only.** If the copy cannot be made (for example R2 is down)
and a fix must go out anyway, a person can run
`IMSDA_PREDEPLOY_BACKUP=skip imsda-deploy` (or the same before
`sh scripts/manual-deploy.sh <sha>`). The deploy then says loudly that no copy
was taken. The timer never sets it. A deploy that stopped on a failed copy marks
that commit in `/var/lib/imsda/failed-sha`, so the timer does not retry it every
two minutes; after fixing the cause, run `imsda-deploy` by hand.

**Deploying a commit from before #1790 by hand.** Its backup image has no
`pre-deploy-backup.sh`. Use the current one:
`IMSDA_BACKUP_IMAGE=ghcr.io/duranttl/imsda-events-backup:main imsda-deploy`.

### When the host takes the backups

If the host (xCloud) already backs up the database to R2 and you do not run
this repository's backup container, a human can make that a standing setting
instead of typing `IMSDA_PREDEPLOY_BACKUP=skip` on every deploy. Create an
empty marker file on the server once:

```
mkdir -p /etc/imsda && touch /etc/imsda/predeploy-backup-by-host
```

`imsda-deploy` and the night timer then take no copy of their own (and don't
wait for the backup image), say so in
the log, and report the result `host` to the System report. Delete the file to
go back to copies taken by the deploy (needs `.env.backup`). This is a human
decision: the host's backup is then the only copy before a migration, so check
now and then that it is recent and restorable. A commit the timer already
marked as failed stays held; run `imsda-deploy` by hand once.

### Restoring from a pre-deploy copy

Restoring over production is a human decision. Use it when a deploy's
database change has to be undone; anything registered or paid after the copy
was taken is lost from the database, so check the time in the name against
recent activity first (Square still holds the payments).

1. Find the copy taken just before the bad deploy:

   ```bash
   docker run --rm -v imsda_events_backups:/backups alpine ls -l /backups/pre-deploy/
   ```

   If the local file is gone, fetch it from R2 with the "Restoring from R2"
   commands below, using the folder `${R2_PREFIX:-imsda-events}/pre-deploy/`,
   into `/root/restore`.

2. Stop the night timer, so it does not deploy the bad commit again, then
   stop the app and the sweeper:

   ```bash
   systemctl stop imsda-autodeploy.timer
   docker stop <app container> imsda-outbox-sweeper
   ```

3. Restore as the role that **owns** the tables (the app's own
   `DATABASE_URL`, in `/home/u_events/.xcloud/.env.dburl` or xCloud's `.env`),
   not a read-mostly backup role. Empty the schema first: `pg_restore --clean`
   only drops what is in the copy, so tables the bad migration created would
   survive and make the fixed release's migration fail with "already exists".
   (For a drill, restore into a scratch database instead.) The emptying and
   the restore run as **one transaction**: if anything fails (for example the
   role cannot recreate the `btree_gist` extension), everything is rolled back
   and the database is left as it was.

   ```bash
   docker run --rm --env-file /home/u_events/.xcloud/.env.dburl \
     --network postgresql_9kgaw_239292_xcloud-network \
     -v imsda_events_backups:/backups:ro --entrypoint sh \
     ghcr.io/duranttl/imsda-events-backup:main -c '
       set -e -o pipefail   # a failed pg_restore stops here
       DB="${DATABASE_URL%%\?*}"   # psql refuses Prisma-only options such as ?schema=
       # COMMIT is sent only if pg_restore read the whole copy; without it
       # psql ends and PostgreSQL rolls the transaction back.
       { echo "BEGIN; DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
         pg_restore --no-owner --no-privileges -f - \
           /backups/pre-deploy/imsda-predeploy-<stamp>-<sha>.pgdump && echo "COMMIT;"
       } | psql "$DB" -v ON_ERROR_STOP=1 --quiet
       psql "$DB" -c "SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY started_at DESC LIMIT 5"'
   ```

   If it prints an error (from `pg_restore` or `psql`), nothing was changed:
   fix the cause (ask the database administrator if it is a permission error)
   before trying again.
   The last lines should list the migrations of the version you are going
   back to, and not the bad one. If `DATABASE_URL` needs `sslmode` or other
   options after the `?`, add them back to `DB`. (From R2, mount
   `-v /root/restore:/restore:ro` and use the `/restore/...` path instead.)

4. Start the version that ran on that database, which the deploy kept as
   `imsda-events:previous`, without re-running the preparation:

   ```bash
   docker tag imsda-events:previous imsda-events:live
   IMSDA_SKIP_DB_PREP=1 docker compose -f /home/u_events/239298/docker-compose.yml up -d --no-deps app
   docker start imsda-outbox-sweeper
   ```

5. Check `/api/health` and a few recent registrations, and write down what was
   restored and why. Turn the timer back on
   (`systemctl start imsda-autodeploy.timer`) only once a fixed commit is on
   `main`.

Uploaded files are not part of this copy; they are not changed by a
migration, so they normally need no restore.

### Record of the first real run

The step has to be run once on a real deploy. After the first night deploy
with the new script, the person who checked it writes the date and the copy's
name here:

- First pre-deploy copy on production: _not yet run_

## The encryption key is backed up separately

`SECRET_ENCRYPTION_KEY` is **not** included in these backups, is **never**
uploaded to this R2 bucket, and must not share its credentials. The dumps hold
the encrypted values; without the key they cannot be read, and with the key in
the same place as the dumps the encryption would protect nothing. Once the
personal-data key is set up (#1652, `docs/DATA-KEY-AZURE-KEY-VAULT.md`), health
records, birth dates, sensitive form answers and calendar addresses need that key
instead: back up the vault key (`az keyvault key backup`) with the offline key
backup, and record the wrapped data key with the deployment settings. A dump
restored without them cannot read those values. Its backup
and one-time test restore are tracked separately in #876. Until that exists,
these backups are not a complete recovery.

## Secrets and logs

R2 and database credentials exist only in `/home/u_events/.xcloud/.env.backup`.
They are not in the repository, the image, or the scripts' output
(`offsite-r2.sh` prints the file name, bucket and prefix, never the keys; status
rows hold times, sizes and flags). Rotate the R2 token in Cloudflare and edit the
env file, then `docker restart imsda-backup`.

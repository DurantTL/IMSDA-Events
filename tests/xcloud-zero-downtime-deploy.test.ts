import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// #1263: deploys switch to the new version without stopping the site.
const root = process.cwd();
const deployScript = path.join(root, "deploy/xcloud/deploy.sh");
const autodeployScript = path.join(root, "deploy/xcloud/autodeploy.sh");
const entrypoint = path.join(root, "docker-entrypoint.sh");
const holdingServer = path.join(root, "deploy/startup-holding-server.mjs");
const sha = "b".repeat(40);

// docker logs every call with the prep/skip variables it was given.
const fakeDocker = `#!/bin/sh
echo "$* prep=\${IMSDA_PREP_ONLY:-} skip=\${IMSDA_SKIP_DB_PREP:-}" >> "$FAKE_LOG"
case "$1" in
  image) case "$*" in *--format*) echo "\${FAKE_PREVIOUS:-}" ;; esac; exit 0 ;;
  run) case "$*" in *pre-deploy-backup.sh*) exit "\${FAKE_BACKUP_EXIT:-0}" ;; esac
    exit "\${FAKE_LEGACY_EXIT:-0}" ;;
  compose) case "$*" in
    *printenv*) printf '%s' "$FAKE_TOKEN"; exit 0 ;;
    *" run "*) exit "\${FAKE_PREP_EXIT:-0}" ;;
  esac ;;
esac
exit 0
`;
// curl answers /api/health with FAKE_SHA_<port>, but only when stdin carries the
// bearer header (-H @-) with the token the container reported (FAKE_TOKEN, what
// \`printenv OUTBOX_SWEEP_TOKEN\` answers), like the real endpoint (#1400).
const sweepToken = "synthetic-sweep-token-0123456789-abcdefghij";
const fakeCurl = `#!/bin/sh
echo "curl $*" >> "$FAKE_LOG"
header="$(cat)"
[ "$header" = "Authorization: Bearer $FAKE_TOKEN" ] || exit 0
for arg in "$@"; do
  case "$arg" in
    *:8101/*) printf '{"release":{"sha":"%s"}}' "$FAKE_SHA_8101" ;;
    *:8100/*) printf '{"release":{"sha":"%s"}}' "$FAKE_SHA_8100" ;;
  esac
done
`;
const fakeGit = `#!/bin/sh
echo "${sha}"
`;
const fakeSleep = "#!/bin/sh\nexit 0\n";
const logger = (name: string) => `#!/bin/sh\necho "${name} $*" >> "$FAKE_LOG"\n`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(tools: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "zero-downtime-"));
  dirs.push(dir);
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
  const compose = path.join(dir, "docker-compose.yml");
  writeFileSync(compose, "image: imsda-events:live\n");
  return { dir, bin, compose, log: path.join(dir, "log") };
}

function runDeploy(env: Record<string, string>, git = fakeGit) {
  const ctx = setup({ docker: fakeDocker, curl: fakeCurl, git, sleep: fakeSleep });
  writeFileSync(ctx.log, "");
  const backupEnv = path.join(ctx.dir, ".env.backup");
  writeFileSync(backupEnv, "PGHOST=db\n");
  const result = spawnSync("sh", [deployScript], {
    encoding: "utf8",
    env: {
      NODE_ENV: "test",
      PATH: `${ctx.bin}:/usr/bin:/bin`,
      IMSDA_LOCK_HELD: "1",
      XCLOUD_SITE_PATH: ctx.dir,
      XCLOUD_COMPOSE_FILE: ctx.compose,
      FAKE_TOKEN: sweepToken,
      IMSDA_HEALTH_WAIT_SECONDS: "6",
      IMSDA_CLEANUP: "/nonexistent",
      IMSDA_BACKUP_ENV_FILE: backupEnv,
      IMSDA_FAILED_SHA_FILE: path.join(ctx.dir, "failed-sha"),
      FAKE_PREVIOUS: "c".repeat(40),
      FAKE_LOG: ctx.log,
      ...env,
    },
  });
  const failedFile = path.join(ctx.dir, "failed-sha");
  const failed = existsSync(failedFile) ? readFileSync(failedFile, "utf8").trim() : null;
  return { ...result, failed, calls: readFileSync(ctx.log, "utf8").trim().split("\n") };
}

// git logs every call; fetch and merge exit with FAKE_GIT_FAIL when it is set; rev-parse answers the SHA.
const loggingGit = `#!/bin/sh
echo "git $*" >> "$FAKE_LOG"
case "$*" in
  *fetch*|*merge*) [ -n "$FAKE_GIT_FAIL" ] && exit 1; exit 0 ;;
esac
echo "${sha}"
`;

describe("deploy.sh pulls the newest main first", () => {
  it("fetches and fast-forwards the checkout before it reads which commit to deploy", () => {
    const { status, calls } = runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: sha }, loggingGit);
    expect(status).toBe(0);
    const fetchAt = calls.findIndex((line) => line.includes("fetch --quiet origin main"));
    const mergeAt = calls.findIndex((line) => line.includes("merge --ff-only --quiet origin/main"));
    const revParseAt = calls.findIndex((line) => line.includes("rev-parse HEAD"));
    expect(fetchAt).toBeGreaterThanOrEqual(0);
    expect(mergeAt).toBeGreaterThan(fetchAt);
    expect(revParseAt).toBeGreaterThan(mergeAt);
  });

  it("leaves the checkout alone when IMSDA_NO_PULL is set (what autodeploy does)", () => {
    const { status, calls } = runDeploy({ IMSDA_NO_PULL: "1", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha }, loggingGit);
    expect(status).toBe(0);
    expect(calls.some((line) => line.includes("fetch") || line.includes("merge"))).toBe(false);
  });

  it("says so and deploys the checkout as it is when the pull fails", () => {
    const { status, stderr } = runDeploy({ FAKE_GIT_FAIL: "1", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha }, loggingGit);
    expect(status).toBe(0);
    expect(stderr).toContain("deploying the checkout as it is");
  });
});

describe("deploy.sh zero-downtime switch", () => {
  it("prepares the database and proves the new version on 8101 before touching the live app", () => {
    const { status, calls } = runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(0);
    const prep = calls.findIndex((c) => c.includes("compose") && c.includes(" run ") && c.includes("prep=1"));
    const standby = calls.findIndex((c) => c.includes("up -d --no-deps standby") && c.includes("skip=1"));
    const liveTag = calls.findIndex((c) => c.startsWith(`tag ghcr.io/duranttl/imsda-events:${sha} imsda-events:live`));
    const app = calls.findIndex((c) => c.includes("up -d --no-deps app") && c.includes("skip=1"));
    const removed = calls.findIndex((c, index) => c.includes("rm -sf standby") && index > app);
    expect(prep).toBeGreaterThan(-1);
    expect(standby).toBeGreaterThan(prep);
    expect(liveTag).toBeGreaterThan(standby);
    expect(app).toBeGreaterThan(liveTag);
    expect(removed).toBeGreaterThan(app);
  });

  it("leaves the live version alone when the new version never reports its SHA", () => {
    const { status, calls, stderr, failed } = runDeploy({ FAKE_SHA_8101: "c".repeat(40), FAKE_SHA_8100: "c".repeat(40) });
    expect(status).toBe(1);
    expect(stderr).toContain("live app was not restarted");
    expect(failed).toBe(sha);
    expect(calls.some((c) => c.includes("imsda-events:live") && c.startsWith("tag"))).toBe(false);
    expect(calls.some((c) => c.includes(" app"))).toBe(false);
  });

  it("stops before starting anything when the migrations fail", () => {
    const { status, calls, stderr } = runDeploy({ FAKE_PREP_EXIT: "1", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(1);
    expect(stderr).toContain("Migrations or syncs");
    expect(calls.some((c) => c.includes("up -d"))).toBe(false);
  });

  it("puts the previous image back when the live app does not come up on the new SHA", () => {
    const { status, calls } = runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: "c".repeat(40) });
    expect(status).toBe(1);
    expect(calls).toContain("tag imsda-events:previous imsda-events:live prep= skip=");
    // The previous version restarts without re-running the preparation, and
    // the standby is removed only after that.
    const rollback = calls.findIndex((c, index) => c.includes("up -d --no-deps app") && index > calls.indexOf("tag imsda-events:previous imsda-events:live prep= skip="));
    expect(calls[rollback]).toContain("skip=1");
    expect(calls.findIndex((c, index) => c.includes("rm -sf standby") && index > rollback)).toBeGreaterThan(rollback);
  });

  it("sends the sweep token on stdin, never on the command line", () => {
    const { status, calls } = runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(0);
    const curls = calls.filter((c) => c.startsWith("curl "));
    expect(curls.length).toBeGreaterThan(0);
    expect(curls.every((c) => c.includes("-H @-"))).toBe(true);
    expect(calls.join("\n")).not.toContain(sweepToken);
  });

  it("sends a token with literal quotes verbatim, as the app received it", () => {
    const quoted = `"${sweepToken}"`;
    const { status, calls } = runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: sha, FAKE_TOKEN: quoted });
    expect(status).toBe(0);
    expect(calls.join("\n")).not.toContain(sweepToken);
  });

  it("asks the standby and the live app for their own token", () => {
    const { calls } = runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(calls.some((c) => c.includes("--profile standby exec -T standby printenv OUTBOX_SWEEP_TOKEN"))).toBe(true);
    expect(calls.some((c) => c.includes(" exec -T app printenv OUTBOX_SWEEP_TOKEN"))).toBe(true);
  });

  it("fails closed without calling the endpoint when the container has no token", () => {
    const { status, calls, stderr, stdout, failed } = runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: sha, FAKE_TOKEN: "" });
    expect(status).toBe(1);
    expect(stderr).toContain("did not become healthy on port 8101");
    expect(failed).toBe(sha);
    expect(calls.some((c) => c.startsWith("curl "))).toBe(false);
    expect(calls.some((c) => c.startsWith("tag ") && c.includes("imsda-events:live"))).toBe(false);
    expect(`${stdout}${stderr}`).not.toContain(sweepToken);
  });

  it("clears the failed marker after a successful deploy", () => {
    expect(runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: sha }).failed).toBeNull();
  });

  it("stops without changing anything when Docker cannot inspect the image", () => {
    const { status, calls, stderr } = runDeploy({ FAKE_LEGACY_EXIT: "125", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(1);
    expect(stderr).toContain("Could not inspect");
    expect(calls.some((c) => c.includes("up -d") || c.includes("imsda-events:live"))).toBe(false);
  });

  it("runs the preparation without a terminal so a deploy from SSH cannot stall", () => {
    const { calls } = runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(calls.find((c) => c.includes("compose") && c.includes(" run "))).toContain("run -T --rm --no-deps --name imsda-prep standby");
  });

  it("switches an image built before #1263 the old way instead of hanging on its prep run", () => {
    const { status, calls } = runDeploy({ FAKE_LEGACY_EXIT: "1", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(0);
    expect(calls.some((c) => c.includes(" run ") && c.includes("compose"))).toBe(false);
    expect(calls.some((c) => c.includes("standby"))).toBe(false);
    expect(calls.some((c) => c.includes("up -d --no-deps app"))).toBe(true);
  });
});

// #1790: a database copy is taken before anything can migrate the database.
describe("deploy.sh pre-deploy database copy", () => {
  const isBackup = (c: string) => c.startsWith("run ") && c.includes("pre-deploy-backup.sh");

  it("copies the database with the same commit's backup image before the migrations run", () => {
    const { status, calls } = runDeploy({ FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(0);
    expect(calls).toContain(`pull --quiet ghcr.io/duranttl/imsda-events-backup:${sha} prep= skip=`);
    const backup = calls.findIndex(isBackup);
    const prep = calls.findIndex((c) => c.includes("compose") && c.includes(" run ") && c.includes("prep=1"));
    expect(backup).toBeGreaterThan(-1);
    expect(prep).toBeGreaterThan(backup);
    const line = calls[backup];
    expect(line).toContain("--network postgresql_9kgaw_239292_xcloud-network");
    expect(line).toContain("-v imsda_events_backups:/backups");
    expect(line).toContain(`ghcr.io/duranttl/imsda-events-backup:${sha} /usr/local/bin/pre-deploy-backup.sh ${sha}`);
  });

  it("stops before any migration or restart when the copy fails", () => {
    const { status, calls, stderr, failed } = runDeploy({ FAKE_BACKUP_EXIT: "1", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(1);
    expect(stderr).toContain("database copy");
    expect(failed).toBe(sha);
    expect(calls.some((c) => c.includes("compose") && c.includes(" run "))).toBe(false);
    expect(calls.some((c) => c.includes("up -d") || (c.startsWith("tag") && c.includes("imsda-events:live")))).toBe(false);
  });

  it("stops when the backup env file is missing", () => {
    const { status, calls, stderr } = runDeploy({ IMSDA_BACKUP_ENV_FILE: "/nonexistent/.env.backup", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(1);
    expect(stderr).toContain("No database copy was taken");
    expect(calls.some(isBackup)).toBe(false);
    expect(calls.some((c) => c.includes("up -d"))).toBe(false);
  });

  it("also copies before the old-style switch for images from before #1263", () => {
    const { status, calls } = runDeploy({ FAKE_LEGACY_EXIT: "1", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(0);
    const backup = calls.findIndex(isBackup);
    expect(backup).toBeGreaterThan(-1);
    expect(calls.findIndex((c) => c.includes("up -d --no-deps app"))).toBeGreaterThan(backup);
  });

  it("takes no copy when the host-backup marker file exists, even without an env file", () => {
    const marker = path.join(tmpdir(), `imsda-marker-${process.pid}`);
    writeFileSync(marker, "");
    const { status, calls, stderr } = runDeploy({ IMSDA_HOST_BACKUP_MARKER: marker, IMSDA_BACKUP_ENV_FILE: "/nonexistent/.env.backup", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(0);
    expect(stderr).toContain("host backs up the database");
    expect(calls.some(isBackup)).toBe(false);
    // Nothing here would use the backup image, so the deploy doesn't wait for it.
    expect(calls.some((c) => c.startsWith("pull ") && c.includes("-backup:"))).toBe(false);
  });

  it("skips the copy only when a person sets IMSDA_PREDEPLOY_BACKUP=skip, and says so", () => {
    const { status, calls, stderr } = runDeploy({ IMSDA_PREDEPLOY_BACKUP: "skip", FAKE_SHA_8101: sha, FAKE_SHA_8100: sha });
    expect(status).toBe(0);
    expect(stderr).toContain("no database copy was taken");
    expect(calls.some(isBackup)).toBe(false);
  });
});

describe("autodeploy.sh night window", () => {
  // git logs every call; rev-parse answers FAKE_ORIGIN. docker answers the live
  // label from FAKE_LIVE and pulls succeed unless FAKE_PULL_EXIT is set.
  const autoGit = `#!/bin/sh
echo "git $*" >> "$FAKE_LOG"
case "$*" in *rev-parse*) echo "$FAKE_ORIGIN" ;; *fetch*) exit "\${FAKE_FETCH_EXIT:-0}" ;; esac
exit 0
`;
  const autoDocker = `#!/bin/sh
echo "docker $*" >> "$FAKE_LOG"
case "$1" in
  image) echo "$FAKE_LIVE" ;;
  pull) exit "\${FAKE_PULL_EXIT:-0}" ;;
esac
exit 0
`;
  const fakeDate = `#!/bin/sh
echo "$TZ" > "$FAKE_LOG.tz"
echo "$FAKE_HOUR"
`;

  function runAutodeploy(env: Record<string, string>) {
    const ctx = setup({ git: autoGit, docker: autoDocker, date: fakeDate, "imsda-deploy": logger("imsda-deploy") });
    writeFileSync(ctx.log, "");
    writeFileSync(`${ctx.log}.tz`, "");
    const result = spawnSync("sh", [autodeployScript], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: `${ctx.bin}:/usr/bin:/bin`,
        XCLOUD_SITE_PATH: ctx.dir,
        IMSDA_DEPLOY: path.join(ctx.bin, "imsda-deploy"),
        FAKE_LOG: ctx.log,
        FAKE_ORIGIN: sha,
        FAKE_LIVE: "c".repeat(40),
        IMSDA_FAILED_SHA_FILE: path.join(ctx.dir, "failed-sha"),
        ...env,
      },
    });
    return { ...result, calls: readFileSync(ctx.log, "utf8"), tz: readFileSync(`${ctx.log}.tz`, "utf8").trim() };
  }

  it("fetches origin/main and deploys a published commit inside the window, moving the checkout only then", () => {
    const { status, calls, tz } = runAutodeploy({ FAKE_HOUR: "02" });
    expect(status).toBe(0);
    expect(tz).toBe("America/Chicago");
    expect(calls).toContain("fetch --quiet origin main");
    expect(calls).toContain(`docker pull --quiet ghcr.io/duranttl/imsda-events:${sha}`);
    expect(calls.indexOf("merge --ff-only --quiet origin/main")).toBeLessThan(calls.indexOf("imsda-deploy"));
    expect(calls).toContain("imsda-deploy");
  });

  it.each(["05", "08", "13", "23"])("waits outside the default window (hour %s) without touching the checkout", (hour) => {
    const { status, calls } = runAutodeploy({ FAKE_HOUR: hour });
    expect(status).toBe(0);
    expect(calls).not.toContain("merge");
    expect(calls).not.toContain("imsda-deploy");
  });

  it("honours a custom window", () => {
    expect(runAutodeploy({ FAKE_HOUR: "09", IMSDA_DEPLOY_WINDOW: "08-10" }).calls).toContain("imsda-deploy");
  });

  it("supports a window that crosses midnight", () => {
    expect(runAutodeploy({ FAKE_HOUR: "23", IMSDA_DEPLOY_WINDOW: "22-02" }).calls).toContain("imsda-deploy");
    expect(runAutodeploy({ FAKE_HOUR: "01", IMSDA_DEPLOY_WINDOW: "22-02" }).calls).toContain("imsda-deploy");
    expect(runAutodeploy({ FAKE_HOUR: "03", IMSDA_DEPLOY_WINDOW: "22-02" }).calls).not.toContain("imsda-deploy");
  });

  it("does not retry a commit that already failed to deploy", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "failed-sha-"));
    dirs.push(dir);
    writeFileSync(path.join(dir, "failed-sha"), `${sha}\n`);
    const { calls } = runAutodeploy({ FAKE_HOUR: "02", IMSDA_FAILED_SHA_FILE: path.join(dir, "failed-sha") });
    expect(calls).not.toContain("imsda-deploy");
  });

  it("tells imsda-deploy not to pull, so it deploys the commit that was checked", () => {
    const ctx = setup({ git: autoGit, docker: autoDocker, date: fakeDate, "imsda-deploy": "#!/bin/sh\necho \"no_pull=$IMSDA_NO_PULL\" >> \"$FAKE_LOG\"\n" });
    writeFileSync(ctx.log, "");
    writeFileSync(`${ctx.log}.tz`, "");
    spawnSync("sh", [autodeployScript], {
      encoding: "utf8",
      env: { NODE_ENV: "test", PATH: `${ctx.bin}:/usr/bin:/bin`, XCLOUD_SITE_PATH: ctx.dir, IMSDA_DEPLOY: path.join(ctx.bin, "imsda-deploy"), FAKE_LOG: ctx.log, FAKE_ORIGIN: sha, FAKE_LIVE: "c".repeat(40), FAKE_HOUR: "02", IMSDA_FAILED_SHA_FILE: path.join(ctx.dir, "failed-sha") },
    });
    expect(readFileSync(ctx.log, "utf8")).toContain("no_pull=1");
  });

  it("does nothing when origin/main is already live", () => {
    const { calls } = runAutodeploy({ FAKE_HOUR: "02", FAKE_LIVE: sha });
    expect(calls).not.toContain("merge");
    expect(calls).not.toContain("imsda-deploy");
  });

  it("waits when the image is not published yet", () => {
    const { status, calls } = runAutodeploy({ FAKE_HOUR: "02", FAKE_PULL_EXIT: "1" });
    expect(status).toBe(0);
    expect(calls).not.toContain("merge");
    expect(calls).not.toContain("imsda-deploy");
  });

  it("skips the run when the fetch fails", () => {
    const { status, calls } = runAutodeploy({ FAKE_HOUR: "02", FAKE_FETCH_EXIT: "1" });
    expect(status).toBe(0);
    expect(calls).not.toContain("imsda-deploy");
  });
});

describe("docker-entrypoint.sh preparation modes", () => {
  function runEntrypoint(env: Record<string, string>) {
    const ctx = setup({ npx: logger("npx"), npm: logger("npm") });
    writeFileSync(ctx.log, "");
    const result = spawnSync("sh", [entrypoint, "echo", "app-started"], {
      encoding: "utf8",
      env: { NODE_ENV: "test", PATH: `${ctx.bin}:/usr/bin:/bin`, FAKE_LOG: ctx.log, ...env },
    });
    return { ...result, calls: readFileSync(ctx.log, "utf8").trim() };
  }

  it("skips migrations and syncs when the deploy already ran them", () => {
    const { status, stdout, calls } = runEntrypoint({ IMSDA_SKIP_DB_PREP: "1" });
    expect(status).toBe(0);
    expect(stdout).toContain("app-started");
    expect(calls).toBe("");
  });

  it("runs only the preparation in prep-only mode and never starts the app", () => {
    const { status, stdout, calls } = runEntrypoint({ IMSDA_PREP_ONLY: "1" });
    expect(status).toBe(0);
    expect(stdout).not.toContain("app-started");
    expect(calls).toContain("npx prisma migrate deploy");
    expect(calls).toContain("npm run event-content:sync");
  });

  it("still prepares and starts by default", () => {
    const { status, stdout, calls } = runEntrypoint({});
    expect(status).toBe(0);
    expect(stdout).toContain("app-started");
    expect(calls).toContain("npx prisma migrate deploy");
  });
});

describe("startup holding server", () => {
  it("answers /api/* with a 503 JSON updating message while the app starts", async () => {
    const port = 39_000 + Math.floor(Math.random() * 1000);
    const child = spawn(process.execPath, [holdingServer], { env: { ...process.env, PORT: String(port) } });
    try {
      let response: Response | null = null;
      for (let attempt = 0; attempt < 50 && !response; attempt += 1) {
        response = await fetch(`http://127.0.0.1:${port}/api/registrations`, { method: "POST" }).catch(() => null);
        if (!response) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(response?.status).toBe(503);
      expect(response?.headers.get("retry-after")).toBe("15");
      expect(await response?.json()).toEqual({
        code: "UPDATING",
        message: "The site is updating. Your answers are still here — try again in a minute.",
      });
      const page = await fetch(`http://127.0.0.1:${port}/events`);
      expect(page.status).toBe(503);
      expect(page.headers.get("content-type")).toContain("text/html");
    } finally {
      child.kill("SIGTERM");
    }
  });
});

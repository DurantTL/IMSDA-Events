import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getRateLimitConfiguration } from "@/modules/rate-limit/domain";

const root = path.resolve(__dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("generic compose app port", () => {
  const compose = read("docker-compose.yml");

  it("publishes the app port on loopback unless an address is chosen", () => {
    expect(compose).toContain('"${APP_BIND_ADDRESS:-127.0.0.1}:${APP_PORT:-3100}:3000"');
    expect(compose).not.toMatch(/-\s*"\$\{APP_PORT:-3100\}:3000"/);
  });

  it("documents the address setting in the example environment", () => {
    expect(read(".env.example")).toMatch(/^APP_BIND_ADDRESS=127\.0\.0\.1$/m);
  });
});

describe("forwarded client address", () => {
  it("is ignored unless a number of trusted proxies is set", () => {
    const base = { NODE_ENV: "test" } as unknown as NodeJS.ProcessEnv;
    expect(getRateLimitConfiguration(base).trustedProxyHops).toBe(0);
    expect(getRateLimitConfiguration({ ...base, RATE_LIMIT_TRUSTED_PROXY_HOPS: "1" }).trustedProxyHops).toBe(1);
  });
});

describe("runtime guard installer", () => {
  const installer = read("scripts/install-xcloud-runtime-guard.sh");

  it("downloads from a pinned commit, not a branch", () => {
    expect(installer).toMatch(/^IMSDA_GUARD_PIN_COMMIT="[0-9a-f]{40}"$/m);
    expect(installer).toContain("raw.githubusercontent.com/DurantTL/imsda-events/$IMSDA_GUARD_PIN_COMMIT/");
    expect(installer).not.toMatch(/imsda-events\/main\//);
  });

  it("checks a sha256 before installing and stops on a mismatch", () => {
    expect(installer).toMatch(/^IMSDA_GUARD_PIN_SHA256="[0-9a-f]{64}"$/m);
    const check = installer.indexOf("sha256sum");
    expect(check).toBeGreaterThan(installer.indexOf("curl --fail"));
    expect(check).toBeLessThan(installer.indexOf("install -m 0755"));
    expect(installer).toMatch(/does not match the expected sha256[\s\S]*exit 1/);
  });

  it("has an explicit script for moving the pin", () => {
    const updater = read("scripts/update-xcloud-guard-pin.sh");
    expect(updater).toContain("git -C \"$ROOT\" show \"$COMMIT:scripts/xcloud-post-deploy.sh\"");
    expect(updater).toContain("sha256sum");
  });

  it("stops without editing the installer when the commit is unknown or not on origin/main", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "pin-"));
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe", encoding: "utf8" }).trim();
      mkdirSync(path.join(dir, "scripts"));
      copyFileSync(path.join(root, "scripts/update-xcloud-guard-pin.sh"), path.join(dir, "scripts/update-xcloud-guard-pin.sh"));
      copyFileSync(path.join(root, "scripts/install-xcloud-runtime-guard.sh"), path.join(dir, "scripts/install-xcloud-runtime-guard.sh"));
      writeFileSync(path.join(dir, "scripts/xcloud-post-deploy.sh"), "echo ok\n");
      git("init", "-q");
      git("config", "user.email", "test@example.test");
      git("config", "user.name", "Test");
      git("add", ".");
      git("commit", "-q", "-m", "first");
      const before = readFileSync(path.join(dir, "scripts/install-xcloud-runtime-guard.sh"), "utf8");
      const run = (commit: string) => spawnSync("sh", ["scripts/update-xcloud-guard-pin.sh", commit], { cwd: dir, encoding: "utf8" });

      const missing = run("0".repeat(40));
      expect(missing.status).toBe(1);

      // A commit that is not an ancestor of origin/main is refused when that ref exists.
      git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD"));
      writeFileSync(path.join(dir, "scripts/xcloud-post-deploy.sh"), "echo changed\n");
      git("commit", "-q", "-am", "second");
      const unmerged = run(git("rev-parse", "HEAD"));
      expect(unmerged.status).toBe(1);
      expect(unmerged.stderr).toMatch(/not part of origin\/main/);

      expect(readFileSync(path.join(dir, "scripts/install-xcloud-runtime-guard.sh"), "utf8")).toBe(before);

      const merged = run(git("rev-parse", "HEAD~1"));
      expect(merged.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

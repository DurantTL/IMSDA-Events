import { readFileSync } from "node:fs";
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
});

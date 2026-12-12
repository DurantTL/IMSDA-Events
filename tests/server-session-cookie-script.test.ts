import { afterEach, describe, expect, it, vi } from "vitest";
import { serverCookieName, serverCookieSecure } from "../scripts/support/server-session-cookie";

const cookie = { hostName: "__Host-imsda_session", legacyName: "imsda_session" };

describe("server session cookie helper for scripts", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the __Host- name and Secure by default, whatever NODE_ENV is", () => {
    vi.stubEnv("APP_SERVER_MODE", "");
    vi.stubEnv("NODE_ENV", "test");
    expect(serverCookieName(cookie)).toBe("__Host-imsda_session");
    expect(serverCookieSecure()).toBe(true);
  });

  it("uses the plain name and no Secure flag against a development server", () => {
    vi.stubEnv("APP_SERVER_MODE", "development");
    expect(serverCookieName(cookie)).toBe("imsda_session");
    expect(serverCookieSecure()).toBe(false);
  });
});

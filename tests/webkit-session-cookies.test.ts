/* eslint-disable @typescript-eslint/no-explicit-any -- minimal Playwright context fakes */
import { describe, expect, it } from "vitest";
import { addSessionCookies, applySetCookieHeader, mergeCookieHeader, trackWebkitCookies } from "../scripts/support/webkit-session-cookies";

describe("webkit session cookie helpers", () => {
  it("stores __Host- cookies from Set-Cookie lines and ignores others", () => {
    const jar = new Map<string, string>();
    applySetCookieHeader(jar, "__Host-imsda_session=abc; Path=/; HttpOnly; Secure\nother=1; Path=/\n__Host-att=xyz; Max-Age=3600");
    expect([...jar]).toEqual([["__Host-imsda_session", "abc"], ["__Host-att", "xyz"]]);
  });

  it("removes an entry for an empty value, Max-Age=0 or a past Expires", () => {
    const jar = new Map([["__Host-a", "1"], ["__Host-b", "2"], ["__Host-c", "3"]]);
    applySetCookieHeader(jar, "__Host-a=; Path=/\n__Host-b=2; Max-Age=0\n__Host-c=3; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(jar.size).toBe(0);
  });

  it("keeps an entry whose Expires is in the future", () => {
    const jar = new Map<string, string>();
    applySetCookieHeader(jar, "__Host-a=1; Expires=Fri, 01 Jan 2100 00:00:00 GMT");
    expect(jar.get("__Host-a")).toBe("1");
  });

  it("ignores a missing header", () => {
    const jar = new Map<string, string>();
    applySetCookieHeader(jar, undefined);
    expect(jar.size).toBe(0);
  });

  it("merges with an existing cookie header, replacing same names", () => {
    const jar = new Map([["__Host-a", "new"]]);
    expect(mergeCookieHeader("x=1; __Host-a=old; y=2", jar)).toBe("x=1; y=2; __Host-a=new");
    expect(mergeCookieHeader(undefined, jar)).toBe("__Host-a=new");
    expect(mergeCookieHeader("x=1", new Map())).toBe("x=1");
  });

  it("tracks a webkit context: minted __Host- cookies go to the header Map, others to the jar", async () => {
    const handlers: Record<string, (arg: any) => Promise<void>> = {};
    const added: any[] = [];
    const context = {
      on: (name: string, handler: (arg: any) => Promise<void>) => { handlers[name] = handler; },
      route: async (_pattern: string, handler: (arg: any) => Promise<void>) => { handlers.route = handler; },
      addCookies: async (cookies: any[]) => { added.push(...cookies); },
    };
    const base = "http://localhost:3000";
    const jar = await trackWebkitCookies(context, base);
    await addSessionCookies(context, base, [{ name: "__Host-s", value: "tok" }, { name: "plain", value: "x" }]);
    expect([...jar]).toEqual([["__Host-s", "tok"]]);
    expect(added.map((cookie) => cookie.name)).toEqual(["plain"]);

    const sent: any[] = [];
    const request = (url: string, cookie?: string) => ({ request: () => ({ url: () => url, allHeaders: async () => (cookie ? { cookie } : {}) }), fallback: async (options?: any) => { sent.push(options?.headers?.cookie); }, abort: async () => undefined });
    await handlers.route(request(`${base}/account`, "a=1"));
    await handlers.route(request("https://example.test/x"));
    expect(sent).toEqual(["a=1; __Host-s=tok", undefined]);

    await handlers.response({ url: () => `${base}/sign-out`, allHeaders: async () => ({ "set-cookie": "__Host-s=; Max-Age=0; Path=/" }) });
    expect(jar.size).toBe(0);
  });

  it("uses the cookie jar for every cookie on a context that is not tracked", async () => {
    const added: any[] = [];
    await addSessionCookies({ addCookies: async (cookies: any[]) => { added.push(...cookies); } }, "http://localhost:3000", [{ name: "__Host-s", value: "tok", expires: 5 }]);
    expect(added).toEqual([expect.objectContaining({ name: "__Host-s", value: "tok", domain: "localhost", path: "/", expires: 5 })]);
  });
});

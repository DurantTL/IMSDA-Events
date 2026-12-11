import { describe, expect, it } from "vitest";
import { applySetCookieHeader, mergeCookieHeader } from "../scripts/support/webkit-session-cookies";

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
});

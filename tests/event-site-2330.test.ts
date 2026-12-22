import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ user: null as null | { id: string; globalRole: string | null } }));
const db = vi.hoisted(() => ({ tx: null as unknown, findFirst: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: session.user }) }));
vi.mock("@/modules/events/repository", () => ({
  findActiveMembership: async () => ({ status: "ACTIVE", role: "EVENT_ADMIN", permissions: [] }),
}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/events/archived-read-only-guard", () => ({ refuseArchivedWriteFor: async () => null }));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    $transaction: async (run: (tx: unknown) => unknown) => run(db.tx),
    eventWebsiteAddress: { findFirst: db.findFirst },
  }),
}));

import { config, proxy } from "@/proxy";
import { PUT } from "@/app/api/events/[eventId]/content/website/address/route";
import { withRequestContext } from "@/lib/request-context";
import { eventSiteAddressSchema, RESERVED_EVENT_SITE_ADDRESSES } from "@/modules/events/event-site-address";
import {
  eventSiteBaseDomain,
  eventSiteLabelFromHost,
  eventSiteOrigin,
  eventSiteRoute,
  refuseEventSiteApiRequest,
} from "@/modules/events/event-site-host";
import { hubContentWithMainSiteLinks, landingWithMainSiteLinks, mainSiteHref } from "@/modules/events/event-site-links";
import { eventCanonicalUrl, setEventSiteAddress } from "@/modules/events/event-site-repository";
import { serverEnvSchema } from "@/lib/env";

const env = { EVENT_SITE_BASE_DOMAIN: "example.org", APP_BASE_URL: "https://events.example.org" };

beforeEach(() => {
  vi.stubEnv("EVENT_SITE_BASE_DOMAIN", env.EVENT_SITE_BASE_DOMAIN);
  vi.stubEnv("APP_BASE_URL", env.APP_BASE_URL);
  session.user = { id: "user-1", globalRole: "SYSTEM_ADMIN" };
  db.findFirst.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("event address host parsing (#2330)", () => {
  it("takes exactly one label under the base domain", () => {
    for (const host of ["camp.example.org", "CAMP.Example.ORG", "camp.example.org:443", "camp.example.org."]) {
      expect(eventSiteLabelFromHost(host, env), host).toBe("camp");
    }
    for (const host of [
      "example.org", "a.camp.example.org", "events.example.org", "campexample.org", "camp.example.org.other.test",
      "camp.other.test", "-camp.example.org", "ca_mp.example.org", ".example.org", "localhost:3000", "", null,
    ]) {
      expect(eventSiteLabelFromHost(host, env), String(host)).toBeNull();
    }
  });

  it("is off while the setting is unset or not a domain", () => {
    for (const value of [undefined, "", "  ", "https://example.org", "exa mple.org"]) {
      expect(eventSiteBaseDomain({ EVENT_SITE_BASE_DOMAIN: value }), String(value)).toBeNull();
      expect(eventSiteLabelFromHost("camp.example.org", { ...env, EVENT_SITE_BASE_DOMAIN: value })).toBeNull();
    }
    expect(eventSiteBaseDomain({ EVENT_SITE_BASE_DOMAIN: ".Example.org" })).toBe("example.org");
  });

  it("is checked at startup", () => {
    expect(serverEnvSchema.shape.EVENT_SITE_BASE_DOMAIN.safeParse("https://example.org").success).toBe(false);
    expect(serverEnvSchema.shape.EVENT_SITE_BASE_DOMAIN.safeParse("example.org").success).toBe(true);
  });

  it("serves an event address with the main site's scheme and port", () => {
    expect(eventSiteOrigin("camp", env)).toBe("https://camp.example.org");
    expect(eventSiteOrigin("camp", { EVENT_SITE_BASE_DOMAIN: "sites.test", APP_BASE_URL: "http://main.sites.test:3000" }))
      .toBe("http://camp.sites.test:3000");
  });
});

describe("event address allow-list (#2330)", () => {
  it("knows the event pages and their files, and nothing else", () => {
    expect(eventSiteRoute("/")).toEqual({ kind: "page", pageSlug: null });
    expect(eventSiteRoute("/pages/packing-list")).toEqual({ kind: "page", pageSlug: "packing-list" });
    for (const pathname of ["/_next/static/chunk.js", "/favicon.ico", "/brand/imadventist-symbol.png", "/api/public/events/camp/assets/a1"]) {
      expect(eventSiteRoute(pathname), pathname).toEqual({ kind: "asset" });
    }
    for (const pathname of [
      "/events", "/events/camp", "/register/camp/form", "/sign-in", "/account", "/overview", "/admin", "/event-site/other",
      "/pages", "/pages/a/b", "/brand/../admin", "/brand/wallet/x", "/_next/image", "/api/public/events/camp/assets",
      "/api/public/manage/x", "/site.webmanifest", "/embed/calendar",
    ]) {
      expect(eventSiteRoute(pathname).kind, pathname).toBe("other");
    }
  });

  const request = (url: string, init?: { method?: string }) => {
    const { host } = new URL(url);
    return new NextRequest(url, { ...init, headers: { host } });
  };

  it("draws the event page and extra pages with the internal route and the event pages' policy", () => {
    const home = proxy(request("https://camp.example.org/"));
    expect(home.headers.get("x-middleware-rewrite")).toContain("/event-site/camp");
    expect(home.headers.get("Content-Security-Policy")).toContain("https://www.youtube-nocookie.com");
    const extra = proxy(request("https://camp.example.org/pages/packing"));
    expect(extra.headers.get("x-middleware-rewrite")).toContain("/event-site/camp/pages/packing");
  });

  it("sends every other path to the main site without what was posted", () => {
    for (const [url, method] of [
      ["https://camp.example.org/register/camp/adult?x=1", "GET"],
      ["https://camp.example.org/sign-in", "POST"],
      ["https://camp.example.org/event-site/other", "GET"],
    ] as const) {
      const response = proxy(request(url, { method }));
      expect(response.status).toBe(303);
      const target = new URL(url);
      expect(response.headers.get("location")).toBe(`https://events.example.org${target.pathname}${target.search}`);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });

  it("takes no posts to an event page", () => {
    expect(proxy(request("https://camp.example.org/", { method: "POST" })).status).toBe(405);
    expect(proxy(request("https://camp.example.org/pages/packing", { method: "DELETE" })).status).toBe(405);
  });

  it("is reached for every path on a dotted host, prefetches and files included, and never for API routes", () => {
    const matches = (url: string, headers: Record<string, string> = {}) =>
      unstable_doesMiddlewareMatch({ config, url, headers: { host: "camp.example.org", ...headers } });
    for (const pathname of ["/events/x", "/_next/image", "/fixtures/a.csv", "/embed/embed.js", "/.well-known/a.txt"]) {
      expect(matches(`https://camp.example.org${pathname}`), pathname).toBe(true);
    }
    expect(matches("https://camp.example.org/events/x", { "next-router-prefetch": "1" })).toBe(true);
    expect(matches("https://camp.example.org/api/x")).toBe(false);
  });

  it("changes nothing while the setting is unset", () => {
    vi.stubEnv("EVENT_SITE_BASE_DOMAIN", "");
    for (const url of ["https://camp.example.org/", "https://camp.example.org/sign-in"]) {
      const response = proxy(request(url, { method: "GET" }));
      expect(response.status).toBe(200);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      expect(response.headers.get("location")).toBeNull();
    }
    expect(proxy(request("https://camp.example.org/brand/x.png")).headers.get("Content-Security-Policy")).toBeNull();
    expect(refuseEventSiteApiRequest(new Request("https://camp.example.org/api/x", { headers: { host: "camp.example.org" } }))).toBeNull();
  });
});

describe("API routes on an event address (#2330)", () => {
  const call = async (method: string, pathname: string, host: string, extra: Record<string, string> = {}) => {
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const response = await withRequestContext(handler)(new Request(`http://localhost:3000${pathname}`, { method, headers: { host, ...extra } }));
    return { handler, response };
  };

  it("answers only an event's public files", async () => {
    for (const [method, pathname] of [["POST", "/api/public-metrics"], ["GET", "/api/health"], ["POST", "/api/public/events/camp/assets/a1"]] as const) {
      const { handler, response } = await call(method, pathname, "camp.example.org");
      expect(response.status, `${method} ${pathname}`).toBe(404);
      expect(handler).not.toHaveBeenCalled();
    }
    expect((await call("GET", "/api/public/events/camp/assets/a1", "camp.example.org")).response.status).toBe(200);
  });

  it("reads the Host header, not a forwarded one", async () => {
    expect((await call("POST", "/api/x", "events.example.org", { "x-forwarded-host": "camp.example.org" })).response.status).toBe(200);
    expect((await call("POST", "/api/x", "camp.example.org", { "x-forwarded-host": "events.example.org" })).response.status).toBe(404);
  });

  it("is checked by every API route, through withRequestContext", () => {
    const wrappers = /\b(withRequestContext|mealRoute|stationPostHandler|externalApiRoute|externalApiListRoute)\b/;
    const routes = (folder: string): string[] => readdirSync(folder).flatMap((name) => {
      const full = path.join(folder, name);
      return statSync(full).isDirectory() ? routes(full) : name === "route.ts" ? [full] : [];
    });
    const files = routes(path.join(process.cwd(), "app/api"));
    expect(files.length).toBeGreaterThan(500);
    expect(files.filter((file) => !wrappers.test(readFileSync(file, "utf8")))).toEqual([]);
  });
});

describe("links on an event address (#2330)", () => {
  it("points this site's paths at the main site and leaves others", () => {
    const main = "https://events.example.org";
    expect(mainSiteHref("/events", main)).toBe(`${main}/events`);
    for (const href of ["#top", "https://other.test/a", "//other.test/a", "mailto:a@example.org"]) expect(mainSiteHref(href, main)).toBe(href);
    expect(mainSiteHref("/events", undefined)).toBe("/events");
    expect(landingWithMainSiteLinks({ forms: [{ href: "/register/camp/a" }], generalLink: null, groupRegistration: { href: "/register/camp/group" } }, main))
      .toEqual({ forms: [{ href: `${main}/register/camp/a` }], generalLink: null, groupRegistration: { href: `${main}/register/camp/group` } });
    expect(hubContentWithMainSiteLinks({ notices: [{ linkHref: "/calendar" }], footer: { links: [{ href: "/clubs" }] } }, main))
      .toEqual({ notices: [{ linkHref: `${main}/calendar` }], footer: { links: [{ href: `${main}/clubs` }] } });
  });

  it("uses one canonical address", async () => {
    db.findFirst.mockResolvedValue({ address: "camp" });
    expect(await eventCanonicalUrl("camp-2027")).toBe("https://camp.example.org/");
    expect(await eventCanonicalUrl("camp-2027", "packing")).toBe("https://camp.example.org/pages/packing");
    db.findFirst.mockResolvedValue(null);
    expect(await eventCanonicalUrl("camp-2027")).toBe("https://events.example.org/events/camp-2027");
    vi.stubEnv("EVENT_SITE_BASE_DOMAIN", "");
    db.findFirst.mockClear();
    expect(await eventCanonicalUrl("camp-2027")).toBe("https://events.example.org/events/camp-2027");
    expect(db.findFirst).not.toHaveBeenCalled();
  });
});

describe("setting an event website's address (#2330)", () => {
  const audit = vi.fn();
  const upsert = vi.fn();
  beforeEach(() => {
    audit.mockReset();
    upsert.mockReset();
    db.tx = { eventWebsiteAddress: { findUnique: async () => null, upsert, delete: vi.fn() }, auditLog: { create: audit } };
  });
  const put = (address: string) => PUT(
    new Request("https://events.example.org/api/events/e1/content/website/address", {
      method: "PUT", headers: { host: "events.example.org" }, body: JSON.stringify({ address }),
    }),
    { params: Promise.resolve({ eventId: "e1" }) },
  );

  it("refuses reserved and malformed names", () => {
    for (const name of [...RESERVED_EVENT_SITE_ADDRESSES.filter((entry) => entry.length > 1), "A B", "-a", "a-", "a--b", "a.b", "x"]) {
      expect(eventSiteAddressSchema.safeParse(name).success, name).toBe(false);
    }
    expect(eventSiteAddressSchema.parse(" CampMeeting ")).toBe("campmeeting");
  });

  it("is for system administrators only, not an event administrator", async () => {
    session.user = { id: "user-2", globalRole: null };
    expect((await put("camp")).status).toBe(403);
    session.user = null;
    expect((await put("camp")).status).toBe(401);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("saves and writes an audit entry", async () => {
    const response = await put("camp");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ address: "camp" });
    expect(upsert).toHaveBeenCalledOnce();
    expect(audit.mock.calls[0]![0].data).toMatchObject({
      eventId: "e1", actorUserId: "user-1", action: "EVENT_WEBSITE_ADDRESS_CHANGED", metadata: { before: "", after: "camp" },
    });
  });

  it("refuses the main site's own host and works only while addresses are on", async () => {
    vi.stubEnv("APP_BASE_URL", "https://portal.example.org");
    await expect(setEventSiteAddress("e1", "portal", "user-1")).rejects.toMatchObject({ code: "ADDRESS_RESERVED" });
    vi.stubEnv("EVENT_SITE_BASE_DOMAIN", "");
    await expect(setEventSiteAddress("e1", "camp", "user-1")).rejects.toMatchObject({ code: "ADDRESSES_OFF" });
    expect(upsert).not.toHaveBeenCalled();
  });
});

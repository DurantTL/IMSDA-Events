import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ user: null as null | { id: string; globalRole: string | null } }));
const db = vi.hoisted(() => ({ tx: null as unknown, findFirst: vi.fn(), findUnique: vi.fn(), asset: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: session.user }) }));
vi.mock("@/modules/events/repository", () => ({
  findActiveMembership: async () => ({ status: "ACTIVE", role: "EVENT_ADMIN", permissions: [] }),
}));
vi.mock("@/modules/events/asset-repository", () => ({ findPublishedEventAsset: db.asset }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/events/archived-read-only-guard", () => ({ refuseArchivedWriteFor: async () => null }));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    $transaction: async (run: (tx: unknown) => unknown) => run(db.tx),
    eventWebsiteAddress: { findFirst: db.findFirst, findUnique: db.findUnique },
  }),
}));

import { config, proxy } from "@/proxy";
import { PUT } from "@/app/api/events/[eventId]/content/website/address/route";
import { GET as getAsset } from "@/app/api/public/events/[eventSlug]/assets/[assetId]/route";
import { FormsHelpSections } from "@/components/forms-help";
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
    for (const value of [undefined, "", "  ", "org", "localhost", "https://example.org", "exa mple.org"]) {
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

  it("uses one canonical address, and the event's own only once staff say it works", async () => {
    db.findFirst.mockResolvedValue({ address: "camp" });
    expect(await eventCanonicalUrl("camp-2027")).toBe("https://camp.example.org/");
    expect(await eventCanonicalUrl("camp-2027", "packing")).toBe("https://camp.example.org/pages/packing");
    expect(db.findFirst.mock.calls[0]![0].where.useForLinks).toBe(true);
    db.findFirst.mockResolvedValue(null);
    expect(await eventCanonicalUrl("camp-2027")).toBe("https://events.example.org/events/camp-2027");
    vi.stubEnv("EVENT_SITE_BASE_DOMAIN", "");
    db.findFirst.mockClear();
    expect(await eventCanonicalUrl("camp-2027")).toBe("https://events.example.org/events/camp-2027");
    expect(db.findFirst).not.toHaveBeenCalled();
  });
});

describe("an event address's files (#2330)", () => {
  const get = (host: string) => getAsset(
    new Request("https://events.example.org/api/public/events/camp-2027/assets/a1", { headers: { host } }),
    { params: Promise.resolve({ eventSlug: "camp-2027", assetId: "a1" }) },
  );

  it("are its own event's only", async () => {
    db.asset.mockResolvedValue(null);
    db.findUnique.mockResolvedValue({ event: { slug: "other-2027" } });
    expect((await get("camp.example.org")).status).toBe(404);
    expect(db.asset).not.toHaveBeenCalled();
    db.findUnique.mockResolvedValue({ event: { slug: "camp-2027" } });
    await get("camp.example.org");
    expect(db.asset).toHaveBeenCalledOnce();
  });
});

describe("Help on an event address (#2330)", () => {
  const contact = { email: "help@example.org", phone: "" };

  it("sends problem reports to the main site instead of posting", () => {
    const html = renderToStaticMarkup(createElement(FormsHelpSections, { contact, mainSiteHref: "https://events.example.org/" }));
    expect(html).toContain('href="https://events.example.org/"');
    expect(html).not.toContain("<textarea");
  });
});

describe("setting an event website's address (#2330)", () => {
  const audit = vi.fn();
  const upsert = vi.fn();
  const remove = vi.fn();
  const removeHeld = vi.fn();
  let rows: Record<string, { eventId: string; address: string; useForLinks: boolean; archivedAt: Date | null }>;
  beforeEach(() => {
    audit.mockReset();
    upsert.mockReset();
    remove.mockReset();
    removeHeld.mockReset().mockResolvedValue({ count: 1 });
    rows = {};
    db.tx = {
      event: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === "missing" ? null : { id: where.id }) },
      eventWebsiteAddress: {
        findUnique: async ({ where }: { where: { eventId?: string; address?: string } }) => {
          const row = Object.values(rows).find((entry) => (where.eventId ? entry.eventId === where.eventId : entry.address === where.address));
          return row ? { ...row, event: { name: "Synthetic Camp", archivedAt: row.archivedAt } } : null;
        },
        upsert,
        delete: remove,
        deleteMany: removeHeld,
      },
      auditLog: { create: audit },
    };
  });
  const put = (body: Record<string, unknown>, eventId = "e1") => PUT(
    new Request(`https://events.example.org/api/events/${eventId}/content/website/address`, {
      method: "PUT", headers: { host: "events.example.org" }, body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ eventId }) },
  );

  it("refuses reserved and malformed names", () => {
    for (const name of [...RESERVED_EVENT_SITE_ADDRESSES.filter((entry) => entry.length > 1), "A B", "-a", "a-", "a--b", "a.b", "x"]) {
      expect(eventSiteAddressSchema.safeParse(name).success, name).toBe(false);
    }
    expect(eventSiteAddressSchema.parse(" CampMeeting ")).toBe("campmeeting");
  });

  it("is for system administrators only, not an event administrator", async () => {
    session.user = { id: "user-2", globalRole: null };
    expect((await put({ address: "camp" })).status).toBe(403);
    session.user = null;
    expect((await put({ address: "camp" })).status).toBe(401);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("saves with shared links off and writes an audit entry", async () => {
    const response = await put({ address: "camp", useForLinks: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ address: "camp", useForLinks: false });
    expect(audit.mock.calls[0]![0].data).toMatchObject({
      eventId: "e1", actorUserId: "user-1", action: "EVENT_WEBSITE_ADDRESS_CHANGED", metadata: { before: "", after: "camp", useForLinks: false },
    });
  });

  it("switches shared links on for a saved name", async () => {
    rows.e1 = { eventId: "e1", address: "camp", useForLinks: false, archivedAt: null };
    expect(await (await put({ address: "camp", useForLinks: true })).json()).toEqual({ address: "camp", useForLinks: true });
    expect(audit).toHaveBeenCalledOnce();
  });

  it("names the event holding a taken name, and takes over only an archived one, when asked", async () => {
    rows.e2 = { eventId: "e2", address: "camp", useForLinks: true, archivedAt: null };
    const taken = await put({ address: "camp", takeOver: true });
    expect(taken.status).toBe(409);
    expect((await taken.json()).message).toContain("Synthetic Camp");
    rows.e2.archivedAt = new Date("2026-01-01T00:00:00Z");
    expect((await (await put({ address: "camp" })).json()).error).toBe("ADDRESS_HELD_BY_ARCHIVED");
    expect(removeHeld).not.toHaveBeenCalled();
    expect((await put({ address: "camp", takeOver: true })).status).toBe(200);
    expect(removeHeld).toHaveBeenCalledWith({ where: { eventId: "e2", address: "camp", event: { archivedAt: { not: null } } } });
    expect(audit.mock.calls.map((call) => call[0].data.eventId)).toEqual(["e2", "e1"]);
  });

  it("says the name is taken when another take-over got there first", async () => {
    rows.e2 = { eventId: "e2", address: "camp", useForLinks: true, archivedAt: new Date("2026-01-01T00:00:00Z") };
    removeHeld.mockResolvedValue({ count: 0 });
    const response = await put({ address: "camp", takeOver: true });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("ADDRESS_TAKEN");
    expect(upsert).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("answers not found for an unknown event", async () => {
    expect((await put({ address: "camp" }, "missing")).status).toBe(404);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("refuses the main site's own host and works only while addresses are on", async () => {
    vi.stubEnv("APP_BASE_URL", "https://portal.example.org");
    await expect(setEventSiteAddress("e1", { address: "portal" }, "user-1")).rejects.toMatchObject({ code: "ADDRESS_RESERVED" });
    vi.stubEnv("EVENT_SITE_BASE_DOMAIN", "");
    await expect(setEventSiteAddress("e1", { address: "camp" }, "user-1")).rejects.toMatchObject({ code: "ADDRESSES_OFF" });
    expect(upsert).not.toHaveBeenCalled();
  });
});

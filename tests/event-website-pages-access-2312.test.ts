import { beforeEach, describe, expect, it, vi } from "vitest";

/** #2312: who is turned away from the extra page routes and pages, and what an unpublished page keeps private. Synthetic data. */

const state = vi.hoisted(() => ({
  user: null as { id: string; globalRole: null } | null,
  permissions: [] as string[],
  sameOrigin: true,
  asset: null as Record<string, unknown> | null,
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  reorder: vi.fn(),
  replace: vi.fn(),
  findPage: vi.fn(),
  previewLink: vi.fn(),
  landing: vi.fn(),
  publicPage: vi.fn(),
  previewPage: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/logger")>()), logError: vi.fn() }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: state.user }) }));
vi.mock("@/modules/access/request-security", () => ({
  rejectCrossOriginRequest: () => (state.sameOrigin ? null : Response.json({ error: "INVALID_REQUEST_ORIGIN" }, { status: 403 })),
}));
vi.mock("@/modules/events/repository", () => ({
  findActiveMembership: async (userId: string, eventId: string) => (eventId === "event-1"
    ? { userId, eventId, role: "READ_ONLY_STAFF", status: "ACTIVE", permissions: state.permissions }
    : null),
}));
vi.mock("@/modules/events/website-pages-repository", () => ({
  EventWebsitePageError: class extends Error { constructor(public code: string, message: string, public field = null) { super(message); } },
  createEventWebsitePage: state.create,
  updateEventWebsitePage: state.update,
  removeEventWebsitePage: state.remove,
  reorderEventWebsitePages: state.reorder,
  listEventWebsitePages: async () => [],
  findEventWebsitePage: state.findPage,
}));
vi.mock("@/modules/events/content-repository", () => ({
  EventContentError: class extends Error {},
  listEventContentSections: async () => [],
  replaceEventContent: state.replace,
}));
vi.mock("@/modules/events/content-html", () => ({ sanitizedHtmlBySection: () => ({}) }));

/** Reads the `where` of the public file lookup against one synthetic file. */
vi.mock("@/lib/prisma", () => {
  type Row = Record<string, unknown>;
  const matches = (row: unknown, where: unknown): boolean => {
    if (where === null || typeof where !== "object") return (row ?? null) === where;
    const filter = where as Row;
    if ("some" in filter) return Array.isArray(row) && row.some((item) => matches(item, filter.some));
    if (row === null || row === undefined) return false;
    return Object.entries(filter).every(([key, expected]) => (key === "OR"
      ? (expected as Row[]).some((option) => matches(row, option))
      : matches((row as Row)[key], expected)));
  };
  return { getPrisma: () => ({ eventAsset: { findFirst: async ({ where }: { where: unknown }) => (matches(state.asset, where) ? state.asset : null) } }) };
});

vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
}));
vi.mock("@/components/public-event-website-page-view", () => ({ PublicEventWebsitePageView: () => null }));
vi.mock("@/components/event-content-blocks", () => ({ publicEventAssetUrl: () => "" }));
vi.mock("@/modules/event-info-cards/repository", () => ({ getAutoEventInfoCards: async () => null }));
vi.mock("@/modules/events/public-repository", () => ({
  getPublicEventLanding: state.landing,
  getPublicEventWebsitePage: state.publicPage,
  isArchivedPublicEventSlug: async () => false,
  getEventPreviewLanding: state.landing,
  getEventPreviewWebsitePage: state.previewPage,
}));
vi.mock("@/modules/events/preview-link-repository", () => ({ findPreviewLinkByToken: state.previewLink }));
vi.mock("@/modules/site-content/hub-content", () => ({ getPublishedHubContent: async () => ({}) }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Synthetic" }) }));

import { POST } from "@/app/api/events/[eventId]/content/pages/route";
import { PUT as REORDER } from "@/app/api/events/[eventId]/content/pages/order/route";
import { DELETE, PATCH } from "@/app/api/events/[eventId]/content/pages/[pageId]/route";
import { GET as CONTENT, PUT as SAVE } from "@/app/api/events/[eventId]/content/pages/[pageId]/content/route";
import PublicPage from "@/app/(public)/events/[eventSlug]/pages/[pageSlug]/page";
import PreviewPage from "@/app/(public)/event-preview/[token]/pages/[pageSlug]/page";
import { findPublishedEventAsset } from "@/modules/events/asset-repository";

const request = (method: string, body?: unknown) => new Request("https://example.test/api", { method, body: body ? JSON.stringify(body) : undefined });
const context = (eventId: string) => ({ params: Promise.resolve({ eventId, pageId: "page-1" }) });
const routes: Array<[string, (eventId: string) => Promise<Response>]> = [
  ["add", (id) => POST(request("POST", { title: "Map" }), context(id))],
  ["reorder", (id) => REORDER(request("PUT", { pageIds: [] }), context(id))],
  ["change", (id) => PATCH(request("PATCH", { isPublished: true }), context(id))],
  ["remove", (id) => DELETE(request("DELETE"), context(id))],
  ["read content", (id) => CONTENT(request("GET"), context(id))],
  ["save content", (id) => SAVE(request("PUT", { sections: [] }), context(id))],
];
const changes = [state.create, state.update, state.remove, state.reorder, state.replace];

beforeEach(() => {
  vi.clearAllMocks();
  state.user = { id: "user-1", globalRole: null };
  state.permissions = ["CONFIGURE_EVENT"];
  state.sameOrigin = true;
  state.asset = null;
});

describe("staff page routes", () => {
  it.each(routes)("%s: refuses a visitor, a role without the permission and another event", async (_name, call) => {
    state.user = null;
    expect((await call("event-1")).status).toBe(401);
    state.user = { id: "user-1", globalRole: null };
    state.permissions = [];
    expect((await call("event-1")).status).toBe(403);
    state.permissions = ["CONFIGURE_EVENT"];
    expect((await call("event-2")).status).toBe(403);
    for (const change of changes) expect(change).not.toHaveBeenCalled();
  });

  it.each(routes.filter(([name]) => name !== "read content"))("%s: refuses another origin", async (_name, call) => {
    state.sameOrigin = false;
    expect((await call("event-1")).status).toBe(403);
    for (const change of changes) expect(change).not.toHaveBeenCalled();
  });

  it("answers 404 for the content of a page that is not this event's", async () => {
    state.findPage.mockResolvedValue(null);
    expect((await CONTENT(request("GET"), context("event-1"))).status).toBe(404);
  });
});

describe("extra page addresses", () => {
  const params = { params: Promise.resolve({ eventSlug: "synthetic", pageSlug: "map", token: "synthetic-token" }) };

  it("is not found while the website is off, or the page is not published or unknown", async () => {
    state.landing.mockResolvedValue({ event: {}, website: { isEnabled: false } });
    await expect(PublicPage(params)).rejects.toThrow("NOT_FOUND");
    expect(state.publicPage).not.toHaveBeenCalled();
    state.landing.mockResolvedValue({ event: {}, website: { isEnabled: true } });
    state.publicPage.mockResolvedValue(null);
    await expect(PublicPage(params)).rejects.toThrow("NOT_FOUND");
    state.landing.mockResolvedValue(null);
    await expect(PublicPage(params)).rejects.toThrow("NOT_FOUND");
  });

  it("previews nothing without a working link, or for a page the event does not have", async () => {
    state.previewLink.mockResolvedValue(null);
    await expect(PreviewPage(params)).rejects.toThrow("NOT_FOUND");
    expect(state.previewPage).not.toHaveBeenCalled();
    state.previewLink.mockResolvedValue({ eventId: "event-1" });
    state.landing.mockResolvedValue({ event: {}, website: null });
    state.previewPage.mockResolvedValue(null);
    await expect(PreviewPage(params)).rejects.toThrow("NOT_FOUND");
  });
});

describe("a file used only on an extra page", () => {
  const event = { slug: "synthetic", isPublished: true, archivedAt: null };
  const file = (isPublished: boolean, websiteOn: boolean, use: "links" | "blockRefs") => {
    const section = { isPublished: true, event, pageId: "page-1", page: { isPublished, event: { website: { isEnabled: websiteOn } } } };
    return { id: "asset-1", event, links: [], blockRefs: [], merchandiseArtworkProducts: [], themeLogoVersions: [], themeHeroVersions: [], [use]: [{ section }] };
  };

  it.each(["links", "blockRefs"] as const)("is served only while that page is published and the website on (%s)", async (use) => {
    state.asset = file(false, true, use);
    expect(await findPublishedEventAsset("synthetic", "asset-1")).toBeNull();
    state.asset = file(true, false, use);
    expect(await findPublishedEventAsset("synthetic", "asset-1")).toBeNull();
    state.asset = file(true, true, use);
    expect(await findPublishedEventAsset("synthetic", "asset-1")).not.toBeNull();
  });
});

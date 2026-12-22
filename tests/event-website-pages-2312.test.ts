import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Extra pages of an event website (#2312). Synthetic data and an in-memory stand-in for the database: page blocks stay
 * off the event page, the event page's save and history leave page blocks alone, pages are added, ordered, published
 * and removed, and menu items lead only to pages that can be opened.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = vi.hoisted(() => ({
  sections: [] as Record<string, unknown>[],
  pages: [] as Record<string, unknown>[],
  versions: [] as Record<string, unknown>[],
  audits: [] as Array<{ action: string; summary: string }>,
  nextId: 1,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logWarn: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/modules/events/image-library", () => ({ keepHeaderImageInLibrary: async () => undefined }));

vi.mock("@/lib/prisma", () => {
  const matches = (row: Row, where: Row = {}) => Object.entries(where).every(([key, expected]) => {
    if (expected && typeof expected === "object" && "not" in expected) return row[key] !== expected.not;
    if (expected && typeof expected === "object" && "in" in expected) return (expected.in as unknown[]).includes(row[key]);
    return row[key] === expected;
  });
  const find = (rows: Row[], where?: Row) => rows.filter((row) => matches(row, where)).sort((a, b) => a.position - b.position);
  const tx = {
    $queryRaw: async () => [],
    eventContentSection: {
      findMany: async ({ where }: { where?: Row } = {}) => find(db.sections as Row[], where).map((row) => ({ ...row })),
      deleteMany: async ({ where }: { where: Row }) => { db.sections = (db.sections as Row[]).filter((row) => !matches(row, where)); },
      create: async ({ data }: { data: Row }) => { db.sections.push({ ...data, id: `sec-${db.nextId++}`, links: data.links?.create ?? [] }); },
    },
    eventWebsitePage: {
      findMany: async ({ where }: { where: Row }) => find(db.pages as Row[], where).map((row) => ({ ...row })),
      findFirst: async ({ where }: { where: Row }) => { const row = find(db.pages as Row[], where)[0]; return row ? { ...row } : null; },
      create: async ({ data }: { data: Row }) => { const page = { isPublished: false, ...data, id: `page-${db.nextId++}` }; db.pages.push(page); return { ...page }; },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const page = (db.pages as Row[]).find((row) => row.id === where.id)!;
        Object.assign(page, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)));
        return { ...page };
      },
      delete: async ({ where }: { where: Row }) => {
        db.pages = (db.pages as Row[]).filter((row) => row.id !== where.id);
        db.sections = (db.sections as Row[]).filter((row) => row.pageId !== where.id);
      },
    },
    eventPageVersion: {
      findFirst: async () => (db.versions.at(-1) as Row | undefined) ?? null,
      create: async ({ data }: { data: Row }) => { db.versions.push(data); },
    },
    auditLog: { create: async ({ data }: { data: { action: string; summary: string } }) => { db.audits.push(data); } },
  };
  const client = { ...tx, $transaction: async (run: (client: typeof tx) => unknown) => run(tx) };
  return { getPrisma: () => client };
});

import { eventContentInputSchema } from "@/modules/events/content-schemas";
import {
  EventContentError,
  listEventContentSections,
  listPublishedEventContentSections,
  replaceEventContent,
} from "@/modules/events/content-repository";
import {
  createEventWebsitePage,
  EventWebsitePageError,
  removeEventWebsitePage,
  reorderEventWebsitePages,
  updateEventWebsitePage,
} from "@/modules/events/website-pages-repository";
import { eventWebsitePageSlugFrom, eventWebsitePageSlugSchema } from "@/modules/events/website-pages";
import { menuPageNote, resolveEventWebsiteMenu } from "@/modules/events/website";

const text = (title: string, patch: Row = {}) => ({ kind: "RICH_TEXT", title, body: `${title} body.`, isPublished: true, ...patch });
const input = (sections: unknown[]) => eventContentInputSchema.parse({ sections });
const save = (sections: unknown[], pageId?: string, isSystemAdmin = false) => replaceEventContent("event-1", input(sections), "user-1", { pageId, isSystemAdmin });
const addPage = (title: string, slug?: string) => createEventWebsitePage("event-1", { title, slug }, "user-1");
const titles = (rows: Array<{ title: string }>) => rows.map((row) => row.title);

beforeEach(() => {
  db.sections = []; db.pages = []; db.versions = []; db.audits = []; db.nextId = 1;
});

describe("page blocks and the event page stay apart", () => {
  it("keeps page blocks off the event page, and each save replaces only its own blocks", async () => {
    await save([text("Welcome")]);
    const page = await addPage("Packing list");
    await save([text("Bring these", { placement: "REGISTRATION_FORM", kind: "CHECKLIST", body: "", items: [{ title: "Bible" }] })], page.id);

    expect(titles(await listEventContentSections("event-1"))).toEqual(["Welcome"]);
    expect(titles(await listPublishedEventContentSections("event-1"))).toEqual(["Welcome"]);
    const own = await listEventContentSections("event-1", page.id);
    expect(titles(own)).toEqual(["Bring these"]);
    // A page has no place on the registration form.
    expect(own[0]!.placement).toBe("PUBLIC_PAGE");

    await save([text("Welcome again")]);
    expect(titles(await listEventContentSections("event-1", page.id))).toEqual(["Bring these"]);
    await save([], page.id);
    expect(titles(await listEventContentSections("event-1"))).toEqual(["Welcome again"]);
  });

  it("writes published versions for the event page only, and audits the page save", async () => {
    const page = await addPage("Directions");
    await save([text("Getting there")], page.id);
    expect(db.versions).toHaveLength(0);
    expect(db.audits.at(-1)).toMatchObject({ action: "EVENT_WEBSITE_PAGE_CONTENT_SAVED", summary: expect.stringContaining("Directions") });
    await save([text("Welcome")]);
    expect(db.versions).toHaveLength(1);
    expect(JSON.stringify(db.versions[0])).not.toContain("Getting there");
  });

  it("refuses a page of another event, or one that was removed", async () => {
    db.pages.push({ id: "other", eventId: "event-2", title: "Theirs", slug: "theirs", position: 0, isPublished: true });
    await expect(save([text("Hello")], "other")).rejects.toBeInstanceOf(EventContentError);
    await expect(save([text("Hello")], "gone")).rejects.toMatchObject({ code: "PAGE_NOT_FOUND" });
    expect(db.sections).toHaveLength(0);
  });

  it("holds custom HTML on a page to the system administrator rule, for saving and for removing the page", async () => {
    const page = await addPage("Extras");
    const html = { kind: "CUSTOM_HTML", title: "Widget", body: "<p>Hi</p>", isPublished: true };
    await expect(save([html], page.id)).rejects.toMatchObject({ code: "CUSTOM_HTML_FORBIDDEN" });
    await save([html], page.id, true);
    await expect(removeEventWebsitePage("event-1", page.id, "user-1", { isSystemAdmin: false })).rejects.toMatchObject({ code: "CUSTOM_HTML_FORBIDDEN" });
    expect(await removeEventWebsitePage("event-1", page.id, "user-1", { isSystemAdmin: true })).toEqual([]);
    expect(db.sections).toHaveLength(0);
  });
});

describe("managing pages", () => {
  it("makes an address from the title, keeps addresses unique and stops at the limit", async () => {
    expect(eventWebsitePageSlugFrom("  Señor's Packing List! ")).toBe("senor-s-packing-list");
    expect(eventWebsitePageSlugSchema.safeParse("Not Ok").success).toBe(false);
    expect((await addPage("Map")).slug).toBe("map");
    expect((await addPage("Map")).slug).toBe("map-2");
    await expect(addPage("Another", "map")).rejects.toMatchObject({ code: "PAGE_ADDRESS_TAKEN", field: "slug" });
    await expect(addPage("!!")).rejects.toMatchObject({ code: "PAGE_ADDRESS_NEEDED" });
    for (let number = 3; number <= 8; number += 1) await addPage(`Page ${number}`);
    await expect(addPage("Ninth")).rejects.toMatchObject({ code: "PAGE_LIMIT" });
  });

  it("never ends a numbered address in a doubled hyphen when the title is long", async () => {
    const title = `${"a".repeat(55)} bbbb`;
    await addPage(title);
    const second = await addPage(title);
    expect(second.slug).toBe(`${"a".repeat(55)}-2`);
    expect(eventWebsitePageSlugSchema.safeParse(second.slug).success).toBe(true);
  });

  it("starts unpublished, then publishes, renames, reorders and removes, each audited", async () => {
    const one = await addPage("One");
    const two = await addPage("Two");
    expect(one.isPublished).toBe(false);
    await updateEventWebsitePage("event-1", one.id, { isPublished: true }, "user-1");
    await updateEventWebsitePage("event-1", one.id, { title: "First", slug: "first" }, "user-1");
    await expect(updateEventWebsitePage("event-1", one.id, { slug: "two" }, "user-1")).rejects.toBeInstanceOf(EventWebsitePageError);
    await expect(updateEventWebsitePage("event-2", one.id, { isPublished: false }, "user-1")).rejects.toMatchObject({ code: "PAGE_NOT_FOUND" });
    expect((await reorderEventWebsitePages("event-1", [two.id, one.id], "user-1")).map((page) => page.title)).toEqual(["Two", "First"]);
    await expect(reorderEventWebsitePages("event-1", [two.id], "user-1")).rejects.toMatchObject({ code: "PAGE_ORDER_STALE" });
    await removeEventWebsitePage("event-1", two.id, "user-1", { isSystemAdmin: false });
    // An empty or unchanged change writes no row.
    await updateEventWebsitePage("event-1", one.id, {}, "user-1");
    await updateEventWebsitePage("event-1", one.id, { title: "First", slug: "first", isPublished: true }, "user-1");
    expect(db.audits.map((audit) => audit.action)).toEqual([
      "EVENT_WEBSITE_PAGE_CREATED", "EVENT_WEBSITE_PAGE_CREATED", "EVENT_WEBSITE_PAGE_PUBLISHED",
      "EVENT_WEBSITE_PAGE_RENAMED", "EVENT_WEBSITE_PAGES_REORDERED", "EVENT_WEBSITE_PAGE_REMOVED",
    ]);
  });
});

describe("menu items that point at pages", () => {
  const menu = [
    { label: "Pack", type: "PAGE" as const, value: "p1" },
    { label: "Gone", type: "PAGE" as const, value: "p9" },
    { label: "Sign up", type: "REGISTER" as const, value: "" },
  ];
  const targets = { registerHref: "#registration-options", helpHref: null };

  it("leaves out a page that can't be opened, and leads in-page items back to the event page", () => {
    const links = resolveEventWebsiteMenu(menu, [], targets, {
      list: [{ id: "p1", slug: "packing" }], hrefFor: (slug) => `/events/x/pages/${slug}`, currentPageId: "p1", base: "/events/x",
    });
    expect(links).toEqual([
      { label: "Pack", href: "/events/x/pages/packing", external: false, current: "page" },
      { label: "Sign up", href: "/events/x#registration-options", external: false },
    ]);
    expect(resolveEventWebsiteMenu(menu, [], targets).map((link) => link.label)).toEqual(["Sign up"]);
  });

  it("tells staff why an item won't show", () => {
    expect(menuPageNote("p9", [])).toContain("removed");
    expect(menuPageNote("p1", [{ id: "p1", isPublished: false }])).toContain("until the page is published");
    expect(menuPageNote("p1", [{ id: "p1", isPublished: true }])).toBeNull();
  });
});

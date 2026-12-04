import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: vi.fn(), clubsAdmin: vi.fn(), events: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: vi.fn(), cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/access/admin-roles", () => ({ isActiveClubsAdministrator: mocks.clubsAdmin, isActiveYouthAdministrator: async () => false }));
vi.mock("@/modules/events/repository", () => ({ listEventsForUser: mocks.events }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: vi.fn() }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: vi.fn() }));
vi.mock("@/components/sign-out-button", () => ({ SignOutButton: () => null }));
vi.mock("@/modules/system-admin/branding", () => import("./support/seeded-branding").then((m) => m.seededBrandingModule()));

import NoAccessPage from "@/app/no-access/page";

const render = async (from?: string) => renderToStaticMarkup(await NoAccessPage({ searchParams: Promise.resolve(from ? { from } : {}) }) as never);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "u1", email: "clubs@example.test", globalRole: null } });
  mocks.events.mockResolvedValue([]);
});

describe("/no-access for a Clubs Administrator (N1, B14)", () => {
  beforeEach(() => mocks.clubsAdmin.mockResolvedValue(true));

  it("says System management needs a system administrator only for from=system, with a link to Club administration", async () => {
    const html = await render("system");
    expect(html).toContain("System management needs a system administrator");
    expect(html).toContain("Ask an Iowa-Missouri Conference system administrator if you need access.");
    expect(html).toContain('href="/admin/clubs"');
    expect(html).not.toContain("No events are assigned");
  });

  it("sends them home to Club administration for any other no-reason arrival", async () => {
    await expect(render()).rejects.toThrow("redirect:/admin/clubs");
    await expect(render("other")).rejects.toThrow("redirect:/admin/clubs");
  });

  it("keeps the event-creation reason", async () => {
    expect(await render("event-setup")).toContain("Creating events needs a system administrator");
  });
});

describe("/no-access for event staff is unchanged", () => {
  it("still says no events are assigned", async () => {
    mocks.clubsAdmin.mockResolvedValue(false);
    expect(await render()).toContain("No events are assigned");
    expect(await render("system")).toContain("No events are assigned");
  });
});

describe("club-scoped refusals give a Clubs Administrator a reason (B14)", () => {
  beforeEach(() => mocks.clubsAdmin.mockResolvedValue(true));

  it.each([
    ["club-only", "Only club organizations are managed from Club administration."],
    ["site-content", "Website content needs the site-content permission"],
    ["health-access", "managed by Iowa-Missouri Conference system administrators"],
  ])("says why for from=%s, names who to ask and links back to Club administration", async (from, words) => {
    const html = await render(from);
    expect(html).toContain(words);
    expect(html).toContain("Ask an Iowa-Missouri Conference system administrator if you need access.");
    expect(html).toContain('href="/admin/clubs"');
    expect(html).not.toContain("No events are assigned");
  });

  it("keeps the existing copy for event staff who arrive with the same reasons", async () => {
    mocks.clubsAdmin.mockResolvedValue(false);
    expect(await render("site-content")).toContain("No events are assigned");
  });

  it("sends the reasons from the pages that refuse", () => {
    const read = (file: string) => readFileSync(`app/(workspace)/admin/${file}/page.tsx`, "utf8");
    for (const file of ["organizations/[organizationId]/profile", "organizations/[organizationId]/directors", "organizations/[organizationId]/club/honors"]) {
      expect(read(file)).toContain('redirect("/no-access?from=club-only")');
    }
    for (const file of ["site-content", "site-content/preview"]) expect(read(file)).toContain('redirect("/no-access?from=site-content")');
    expect(read("health-access")).toContain('redirect("/no-access?from=health-access")');
  });
});

describe("system-only /admin pages send the reason", () => {
  it("adds ?from=system to the redirects in app/(workspace)/admin", () => {
    const root = "app/(workspace)/admin";
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name === "page.tsx" ? [join(dir, entry.name)] : []);
    const plain = walk(root).filter((file) => /globalRole !== "SYSTEM_ADMIN"\) redirect\("\/no-access"\)/.test(readFileSync(file, "utf8")));
    expect(plain).toEqual([]);
    for (const file of ["page.tsx", "email/page.tsx"]) {
      expect(readFileSync(join(root, file), "utf8")).toContain('redirect("/no-access?from=system")');
    }
  });
});

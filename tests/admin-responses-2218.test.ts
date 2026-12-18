import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/** The Responses page for general information forms (#2218). Synthetic data only. */
const mocks = vi.hoisted(() => ({ getCurrentSession: vi.fn(), load: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => { throw new Error(`REDIRECT:${path}`); },
  usePathname: () => "/admin/responses",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: async () => "/login" }));
vi.mock("@/modules/forms-hub/load", () => ({ loadFormsHub: mocks.load }));
vi.mock("@/modules/information-forms/response-review", () => ({ countNewResponses: async () => new Map([["form-a", 2]]) }));

import AdminResponsesPage from "@/app/(workspace)/admin/responses/page";
import { generalResponsesRows, type FormsHubRow } from "@/modules/forms-hub/rows";
import { systemNavGroups } from "@/components/system-navigation";

function row(over: Partial<FormsHubRow>): FormsHubRow {
  const id = over.id ?? "g1";
  return {
    id, kind: "GENERAL", name: "Form", eventName: null, eventId: null, status: "OPEN", statusLabel: "Open", responseCount: 0,
    lastResponseAt: null, editHref: `/admin/information-forms/${id}`, responsesHref: `/admin/information-forms/${id}/responses`, ...over,
  };
}

describe("generalResponsesRows", () => {
  it("keeps only general forms, newest last response first, forms without responses last", () => {
    const rows = generalResponsesRows([
      row({ id: "none-b", name: "B survey" }),
      row({ id: "old", name: "Old", lastResponseAt: "2026-01-02T10:00:00.000Z", responseCount: 1 }),
      row({ id: "club", kind: "CLUB", name: "Club", lastResponseAt: "2026-12-01T10:00:00.000Z" }),
      row({ id: "event", kind: "EVENT", name: "Event", eventName: "Camp", eventId: "e1", lastResponseAt: "2026-12-02T10:00:00.000Z" }),
      row({ id: "new", name: "New", lastResponseAt: "2026-06-02T10:00:00.000Z", responseCount: 4 }),
      row({ id: "none-a", name: "A survey" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["new", "old", "none-a", "none-b"]);
  });
});

describe("Responses page", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("sends signed-out visitors to sign in and non-administrators away", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    await expect(AdminResponsesPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("REDIRECT:/login");
    mocks.getCurrentSession.mockResolvedValue({ user: { globalRole: "EVENT_ADMIN" } });
    await expect(AdminResponsesPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("REDIRECT:/no-access?from=system");
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it("links each general form straight to its responses", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { globalRole: "SYSTEM_ADMIN" } });
    mocks.load.mockResolvedValue([
      row({ id: "g1", name: "Volunteer interest", responseCount: 3, lastResponseAt: "2026-06-02T10:00:00.000Z" }),
      row({ id: "c1", kind: "CLUB", name: "Membership" }),
    ]);
    const html = renderToStaticMarkup(await AdminResponsesPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Volunteer interest");
    expect(html).toContain('href="/admin/information-forms/g1/responses"');
    expect(html).not.toContain("Membership");
  });

  it("sorts by Form, Responses and Last response, keeping the most recent first by default", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { globalRole: "SYSTEM_ADMIN" } });
    mocks.load.mockResolvedValue([
      row({ id: "a", name: "Alpha", responseCount: 9, lastResponseAt: "2026-01-02T10:00:00.000Z" }),
      row({ id: "b", name: "Bravo", responseCount: 2, lastResponseAt: "2026-06-02T10:00:00.000Z" }),
      row({ id: "c", name: "Charlie" }),
    ]);
    const order = (html: string) => [...html.matchAll(/href="\/admin\/information-forms\/(\w)\/responses"/g)].map((match) => match[1]);
    const render = async (params: Record<string, string>) => renderToStaticMarkup(await AdminResponsesPage({ searchParams: Promise.resolve(params) }));
    const byDefault = await render({});
    expect(order(byDefault)).toEqual(["b", "a", "c"]);
    for (const column of ["form", "responses", "last"]) expect(byDefault).toContain(`sort=${column}`);
    expect(byDefault).toContain("View responses</span>");
    expect(order(await render({ sort: "form", dir: "desc" }))).toEqual(["c", "b", "a"]);
    expect(order(await render({ sort: "responses", dir: "desc" }))).toEqual(["a", "b", "c"]);
  });

  it("says so when there are no general forms", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { globalRole: "SYSTEM_ADMIN" } });
    mocks.load.mockResolvedValue([]);
    expect(renderToStaticMarkup(await AdminResponsesPage({ searchParams: Promise.resolve({}) }))).toContain("No general forms yet");
  });
});

describe("admin menu", () => {
  it("lists Responses under Forms", () => {
    const forms = systemNavGroups.find((group) => group.key === "system-forms");
    expect(forms?.items.some((item) => item.href === "/admin/responses" && item.label === "Responses")).toBe(true);
  });
});

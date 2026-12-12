import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { formTemplates } from "@/modules/forms/definition";

const dependencies = vi.hoisted(() => ({
  resolveEventContext: vi.fn(),
  listRegistrations: vi.fn(),
  isClubAudienceEvent: vi.fn(), isBilledLaterEvent: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/modules/events/selection", () => ({ resolveEventContext: dependencies.resolveEventContext }));
vi.mock("@/modules/events/repository", () => ({ isClubAudienceEvent: dependencies.isClubAudienceEvent, isBilledLaterEvent: dependencies.isBilledLaterEvent }));
vi.mock("@/modules/registrations/repository", () => ({ listRegistrations: dependencies.listRegistrations }));

import AttendeeListingPage from "@/app/(workspace)/people/attendees/page";

const definition = formTemplates.find((template) => template.key === "womens_retreat_export")!.definition;

function registration(id: string, status = "CONFIRMED") {
  return {
    id,
    confirmationCode: `WR26-${id}`,
    status,
    accountHolder: { id: `p-${id}`, firstName: "Holder", lastName: id, email: "", phone: "" },
    attendees: [{ id: `at-${id}`, firstName: "Guest", lastName: id, email: "", phone: "", attendeeType: "Adult", responses: { meal_preference: "Vegan", dietary_needs: "synthetic: no peanuts" } }],
    publicSubmission: { definition, responses: {}, attendeeResponses: [] },
  };
}

const render = async (query: Record<string, string> = { event: "evt" }) => renderToStaticMarkup(await AttendeeListingPage({ searchParams: Promise.resolve(query) }));
const context = (permissions: string[]) => ({ event: { id: "evt", name: "Synthetic Retreat" }, permissions });

beforeEach(() => {
  vi.clearAllMocks();
  dependencies.isClubAudienceEvent.mockResolvedValue(false);
  dependencies.isBilledLaterEvent.mockResolvedValue(false);
  dependencies.listRegistrations.mockResolvedValue([registration("R1")]);
});

describe("attendee listing page", () => {
  it("shows the restricted state, and reads nothing, without VIEW_SENSITIVE_DATA", async () => {
    dependencies.resolveEventContext.mockResolvedValue(context(["VIEW_EVENT", "VIEW_REPORTS"]));
    const html = await render();
    expect(html).toContain("The Attendees page is restricted");
    expect(html).not.toContain("WR26-");
    expect(dependencies.listRegistrations).not.toHaveBeenCalled();
  });

  it("lists attendees with dietary text for staff with reports and sensitive access", async () => {
    dependencies.resolveEventContext.mockResolvedValue(context(["VIEW_REPORTS", "VIEW_SENSITIVE_DATA"]));
    const html = await render();
    expect(html).toContain("WR26-R1");
    expect(html).toContain("synthetic: no peanuts");
    expect(html).toContain("Download CSV (all columns)");
    expect(html).not.toContain("Dietary details are limited");
  });

  it("shows submitted club registrations by default on a club event, and only confirmed ones elsewhere (#2017)", async () => {
    dependencies.resolveEventContext.mockResolvedValue(context(["VIEW_REPORTS", "VIEW_SENSITIVE_DATA"]));
    dependencies.listRegistrations.mockResolvedValue([registration("C1", "SUBMITTED")]);
    const general = await render();
    expect(general).toContain("No attendees yet");
    expect(dependencies.listRegistrations).toHaveBeenLastCalledWith("evt", { statuses: ["CONFIRMED"] });

    dependencies.isClubAudienceEvent.mockResolvedValue(true);
    dependencies.isBilledLaterEvent.mockResolvedValue(true);
    const club = await render();
    expect(dependencies.listRegistrations).toHaveBeenLastCalledWith("evt", { statuses: ["CONFIRMED", "SUBMITTED"] });
    expect(club).toContain("WR26-C1");
    expect(club).not.toContain("No attendees yet");
    // The default is not a filter: no "Clear filters", and both boxes reset to ticked.
    expect(club).not.toContain("Clear filters");
    const submittedBox = club.match(/<input[^>]*value="SUBMITTED"[^>]*>/)?.[0] ?? "";
    expect(submittedBox).toContain('data-default-checked=""');
    expect(submittedBox).toMatch(/\schecked=""/);
    // The CSV link carries no statuses, so the download uses the same club default.
    expect(club).toMatch(/href="\/api\/events\/evt\/exports\/attendees"/);
  });

  it("shows submitted registrations by default on a school-billed general event (#2031)", async () => {
    dependencies.resolveEventContext.mockResolvedValue(context(["VIEW_REPORTS", "VIEW_SENSITIVE_DATA"]));
    dependencies.listRegistrations.mockResolvedValue([registration("S1", "SUBMITTED")]);
    dependencies.isBilledLaterEvent.mockResolvedValue(true);
    const school = await render();
    expect(dependencies.listRegistrations).toHaveBeenLastCalledWith("evt", { statuses: ["CONFIRMED", "SUBMITTED"] });
    expect(school).toContain("WR26-S1");
  });

  it("pages the sorted list on the server: the sort covers every attendee, and a header link drops the page (#1458)", async () => {
    dependencies.resolveEventContext.mockResolvedValue(context(["VIEW_REPORTS", "VIEW_SENSITIVE_DATA"]));
    dependencies.listRegistrations.mockResolvedValue(Array.from({ length: 55 }, (_, index) => registration(`R${String(index + 1).padStart(2, "0")}`)));
    const second = await render({ event: "evt", sort: "name", dir: "desc", page: "2" });
    expect(second).toContain("Showing 51\u201355 of 55 attendees");
    expect(second).toContain("Page 2 of 2");
    // Z to A over all 55 people: the last five by name are on page 2, and the first is not.
    expect(second).toContain("WR26-R01");
    expect(second).not.toContain("WR26-R55");
    expect(second).toContain('aria-sort="descending"');
    // The header links start at page 1, and the pager keeps the sort.
    expect(second).not.toMatch(/href="[^"]*dir=asc[^"]*page=/);
    expect(second).toMatch(/rel="prev" href="[^"]*sort=name[^"]*"/);
  });

  it("hides the dietary text and says why when the viewer lacks reports access", async () => {
    dependencies.resolveEventContext.mockResolvedValue(context(["VIEW_SENSITIVE_DATA"]));
    const html = await render();
    expect(html).toContain("WR26-R1");
    expect(html).not.toContain("synthetic: no peanuts");
    expect(html).toContain("Dietary details are limited to staff with health access");
    expect(html).not.toContain("Download CSV");
  });

  it("hides the dietary text on a club event without health access", async () => {
    dependencies.isClubAudienceEvent.mockResolvedValue(true);
    dependencies.resolveEventContext.mockResolvedValue(context(["VIEW_REPORTS", "VIEW_SENSITIVE_DATA"]));
    const html = await render();
    expect(html).not.toContain("synthetic: no peanuts");
    expect(html).toContain("Dietary details are limited to staff with health access");
  });

  it("shows only the chosen view's columns, keeps the CSV link view-free, and falls back on unknown views", async () => {
    dependencies.resolveEventContext.mockResolvedValue(context(["VIEW_REPORTS", "VIEW_SENSITIVE_DATA"]));
    const html = await render({ event: "evt", view: "contacts" });
    const header = html.slice(html.indexOf("<thead"), html.indexOf("</thead>"));
    expect(header).toContain("Account holder email");
    expect(header).not.toContain("Meal preference");
    expect(html).toContain("Contacts view");
    expect(html).toMatch(/exports\/attendees"|exports\/attendees\?(?!.*view=)[^"]*"/);
    expect(html).not.toMatch(/exports\/attendees[^"]*view=/);
    const fallback = await render({ event: "evt", view: "bogus" });
    expect(fallback.slice(fallback.indexOf("<thead"), fallback.indexOf("</thead>"))).toContain("Meal preference");
  });

  it("keeps dietary at Yes or No in the meals view without health access", async () => {
    dependencies.resolveEventContext.mockResolvedValue(context(["VIEW_SENSITIVE_DATA"]));
    const html = await render({ event: "evt", view: "meals" });
    expect(html).not.toContain("synthetic: no peanuts");
    expect(html).toContain("Dietary needs");
    expect(html).not.toContain(">Volunteer<");
  });
});

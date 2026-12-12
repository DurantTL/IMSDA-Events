import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  resolveEventContext: vi.fn(),
  listRegistrations: vi.fn(),
  getEventBadgeBackground: vi.fn(),
  listBadgeBackgroundOptions: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/events/selection", () => ({
  resolveEventContext: dependencies.resolveEventContext,
}));
vi.mock("@/modules/registrations/repository", () => ({
  listRegistrations: dependencies.listRegistrations,
}));
vi.mock("@/modules/checkin/badge-background-repository", () => ({
  getEventBadgeBackground: dependencies.getEventBadgeBackground,
  listBadgeBackgroundOptions: dependencies.listBadgeBackgroundOptions,
}));

import PrintableNameBadgesPage from "@/app/(workspace)/check-in/badges/page";

const registration = {
  id: "registration_1",
  confirmationCode: "REG-1",
  attendees: [{
    id: "attendee_1",
    attendeeType: "Adult",
    firstName: "Sample",
    lastName: "Attendee",
    responses: {},
  }],
};

async function render(query: Record<string, string | string[]>) {
  return renderToStaticMarkup(
    await PrintableNameBadgesPage({ searchParams: Promise.resolve(query) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  dependencies.resolveEventContext.mockResolvedValue({
    event: { id: "event_1", name: "Synthetic Retreat" },
    permissions: ["MANAGE_CHECK_IN"],
  });
  dependencies.listRegistrations.mockResolvedValue([registration]);
  dependencies.getEventBadgeBackground.mockResolvedValue(null);
  dependencies.listBadgeBackgroundOptions.mockResolvedValue([]);
});

describe("printable name badge page layout options", () => {
  it("prints the event title on each label by default", async () => {
    const markup = await render({});
    expect(markup).toContain("<header>Synthetic Retreat</header>");
    expect(markup).toContain("--badge-font-scale:1");
    expect(markup).toContain("badge-sheet-avery-5395");
  });

  it("links to the Avery Design & Print CSV export", async () => {
    const markup = await render({});
    expect(markup).toContain("/api/events/event_1/exports/badge-labels-csv");
    expect(markup).toContain("Download CSV for Avery Design &amp; Print");
  });

  it("shows a screen-only print tip inside the intro that print CSS hides", async () => {
    const markup = await render({});
    expect(markup).toContain("print from Chrome or Edge: Paper size Letter, Margins None");
    expect(markup).toContain("Scale: Custom 100 (not Default), no headers or footers.");
    expect(markup).toContain('class="badge-print-tip"');
  });

  it("carries the Show attendee type setting to the export link", async () => {
    expect(await render({ type: "0" })).toContain("badge-labels-csv?type=0");
    expect(await render({ type: ["0", "1"] })).not.toContain("badge-labels-csv?type=0");
    expect(await render({ type: "0", positionField: "none" })).toContain("badge-labels-csv?type=0");
  });

  it("prints on zero-margin portrait letter paper for every template and orientation", async () => {
    for (const template of ["avery-5395", "avery-5392", "avery-presta-94237"]) {
      for (const orientation of ["landscape", "portrait"]) {
        const markup = await render({ template, orientation });
        expect(markup).toContain("<style>@page { size: letter portrait; margin: 0; }</style>");
      }
    }
  });

  it("offers a Position column select defaulting to none, and carries an eligible choice to the export link", async () => {
    const definition = {
      title: "Synthetic Form",
      description: "",
      confirmationMessage: "Thanks",
      sections: [{ id: "sec_one", title: "Section", description: "", fields: [
        { id: "field_church_role", key: "church_role", label: "Church role", helpText: "", type: "TEXT", scope: "ATTENDEE", required: false, options: [] },
        { id: "field_emergency_role", key: "emergency_role", label: "Emergency contact role", helpText: "", type: "TEXT", scope: "ATTENDEE", required: false, options: [] },
      ] }],
    };
    dependencies.listRegistrations.mockResolvedValue([{ ...registration, publicSubmission: { definition, responses: {} } }]);
    const plain = await render({});
    expect(plain).toContain("None (leave blank)");
    expect(plain).toContain("Church role");
    expect(plain).not.toContain("Emergency contact role");
    expect(plain).not.toContain("positionField=");
    expect(await render({ positionField: "church_role" })).toContain("badge-labels-csv?positionField=church_role");
    expect(await render({ positionField: "emergency_role" })).not.toContain("positionField=");
  });

  it("omits the event title from every label when title=0", async () => {
    const markup = await render({ title: "0" });
    expect(markup).not.toContain("<header>");
    expect(markup).toContain("Attendee");
  });

  it("scales text with the size option and falls back to 100", async () => {
    expect(await render({ size: "130" })).toContain("--badge-font-scale:1.3");
    expect(await render({ size: "bogus" })).toContain("--badge-font-scale:1");
  });

  it("maps old Avery 5163 links to the Presta 94237 sheet", async () => {
    const markup = await render({ template: "avery-5163" });
    expect(markup).toContain("badge-sheet-avery-presta-94237");
    expect(markup).not.toContain("badge-sheet-avery-5163");
  });
});

describe("printable name badge attendee-type line", () => {
  const withTeenAnswer = () => {
    const definition = {
      title: "Synthetic Form",
      description: "",
      confirmationMessage: "Thanks",
      sections: [{ id: "sec_one", title: "Section", description: "", fields: [
        { id: "field_type", key: "attendee_type", label: "Attendee type", helpText: "", type: "SELECT", scope: "ATTENDEE", required: true, options: ["adult", "teen"], optionLabels: { adult: "Adult", teen: "Teen" } },
      ] }],
    };
    dependencies.listRegistrations.mockResolvedValue([{
      ...registration,
      attendees: [{ ...registration.attendees[0], attendeeType: "CHILD", responses: { attendee_type: "teen" } }],
      publicSubmission: { definition, responses: {} },
    }]);
  };

  it("shows the form answer's label by default and offers a checked toggle", async () => {
    withTeenAnswer();
    const markup = await render({});
    expect(markup).toContain("<footer><span>Teen</span></footer>");
    expect(markup).toContain("Show attendee type");
    expect(markup).toMatch(/<input[^>]*name="type"[^>]*checked=""/);
  });

  it("keeps only the shirt span in the footer when the type is hidden and shirt sizes are collected", async () => {
    withTeenAnswer();
    dependencies.resolveEventContext.mockResolvedValue({
      event: { id: "event_1", name: "Synthetic Retreat", collectsShirtSizes: true },
      permissions: ["MANAGE_CHECK_IN"],
    });
    const markup = await render({ type: "0" });
    expect(markup).toContain("<footer><span>Shirt size needed</span></footer>");
    expect(markup).not.toContain(">Teen<");
  });

  it("hides the line, and an empty footer, when type=0", async () => {
    withTeenAnswer();
    const markup = await render({ type: "0" });
    expect(markup).not.toContain("<footer>");
    expect(markup).not.toContain(">Teen<");
    expect(markup).not.toMatch(/<input[^>]*name="type"[^>]*checked=""/);
  });
});

describe("wristband labels on the badge page (#683)", () => {
  const kid = (id: string, first: string, birthDate: string | null) => ({
    id,
    attendeeType: "Child",
    firstName: first,
    lastName: "Sample",
    responses: birthDate ? { birth_date: birthDate } : {},
  });

  beforeEach(() => {
    dependencies.resolveEventContext.mockResolvedValue({
      event: {
        id: "event_1",
        name: "Synthetic Camp Meeting",
        startsAt: new Date("2026-07-20T15:00:00.000Z"),
        timezone: "America/Chicago",
      },
      permissions: ["MANAGE_CHECK_IN"],
    });
    dependencies.listRegistrations.mockResolvedValue([{
      id: "registration_1",
      confirmationCode: "REG-1",
      attendees: [
        kid("k1", "Younger", "2018-03-04"),
        kid("k2", "Twelve", "2014-07-20"),
        kid("k3", "Unknown", null),
        { ...kid("k4", "Grownup", "1980-01-01"), attendeeType: "Adult" },
      ],
    }]);
  });

  it("lists the 94203 template and prints only children under 12 on a 4 x 20 sheet", async () => {
    const markup = await render({ template: "avery-presta-94203" });
    expect(markup).toContain("Avery Presta 94203");
    expect(markup).toContain("badge-sheet-avery-presta-94203");
    expect(markup).toContain("Younger Sample");
    expect(markup).not.toContain("Twelve Sample");
    expect(markup).not.toContain("Grownup Sample");
    expect(markup).not.toContain("Unknown Sample");
    expect(markup).toContain("<strong>1</strong> wristbands (under 12)");
  });

  it("shows the staff-only warning, stamps SAMPLE, and offers no print button while the cafe value is not set", async () => {
    const markup = await render({ template: "avery-presta-94203" });
    expect(markup).toContain("Staff only: the café value is not set up yet.");
    expect(markup).toContain("SAMPLE");
    expect(markup).toContain("Sample · not final");
    expect(markup).not.toContain("Print wristband labels");
    expect(markup).not.toContain("badge-labels-csv");
    expect(markup).toContain("1 attendee has");
    expect(markup).toContain("Ask a system administrator");
    expect(markup).toContain('href="/people/attendees?event=event_1"');
  });

  it("says Not printable on paper and hides the sheets in print while the cafe value is not set", async () => {
    const markup = await render({ template: "avery-presta-94203" });
    expect(markup).toContain("Not printable: café value not set up");
    expect(markup).toMatch(/class="[^"]*draft[^"]*"/);
    const css = readFileSync(join(process.cwd(), "app/(workspace)/check-in/badges/wristband-sheet.module.css"), "utf8");
    const printBlock = css.slice(css.indexOf("@media print"));
    expect(printBlock).toMatch(/\.draft\s*\{\s*display:\s*none/);
    expect(printBlock).toMatch(/\.printBlocked\s*\{[^}]*display:\s*block/);
    expect(css).toMatch(/\.printBlocked\s*\{\s*display:\s*none/);
    expect(css).toMatch(/max\(var\(--type-staff-floor, 0px\), 7pt,/);
  });

  it("uses wristband wording, not name-badge artwork wording, in wristband mode", async () => {
    const markup = await render({ template: "avery-presta-94203" });
    expect(markup).toContain("Printable wristband labels");
    expect(markup).not.toContain("Printable attendee name badges");
    expect(markup).not.toContain("upload artwork");
  });

  it("never sends a birth date or age to the browser", async () => {
    const markup = await render({ template: "avery-presta-94203" });
    expect(markup).not.toContain("2018-03-04");
    expect(markup).not.toContain("2014-07-20");
    expect(markup).not.toContain("1980-01-01");
  });

  it("honours the start-at-label option", async () => {
    const markup = await render({ template: "avery-presta-94203", start: "80" });
    expect(markup).toContain("Wristband sheet 1");
    expect(markup).not.toContain("Wristband sheet 2");
    expect(markup.match(/aria-hidden="true" class="[^"]*empty/g)).toHaveLength(79);
  });
});

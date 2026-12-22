import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  resolveEventContext: vi.fn(),
  listRegistrations: vi.fn(),
  findAttendeeRegistrationId: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/events/selection", () => ({ resolveEventContext: dependencies.resolveEventContext }));
vi.mock("@/modules/registrations/repository", () => ({ listRegistrations: dependencies.listRegistrations }));
vi.mock("@/modules/checkin/name-label-repository", () => ({ findAttendeeRegistrationId: dependencies.findAttendeeRegistrationId }));

import NameLabelPage from "@/app/(workspace)/check-in/name-label/page";
import { NameLabelLink } from "@/components/name-label-link";
import { buildBadgeLabels } from "@/modules/checkin/badge-labels";
import { buildNameLabel, nameLabelFitChars, nameLabelPrintPageRule } from "@/modules/checkin/name-label";

const registration = {
  id: "registration_1",
  confirmationCode: "REG-SECRET99",
  attendees: [{
    id: "attendee_1",
    attendeeType: "Adult",
    firstName: "Sample",
    lastName: "Attendee",
    responses: { birth_date: "1980-02-03", shirt_size: "L", dietary_needs: "Synthetic allergy note" },
  }],
};

async function render(query: Record<string, string>) {
  return renderToStaticMarkup(await NameLabelPage({ searchParams: Promise.resolve(query) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  dependencies.resolveEventContext.mockResolvedValue({
    event: { id: "event_1", name: "Synthetic Camp Meeting" },
    permissions: ["MANAGE_CHECK_IN"],
  });
  dependencies.findAttendeeRegistrationId.mockResolvedValue("registration_1");
  dependencies.listRegistrations.mockResolvedValue([registration]);
});

describe("single name label page (#894)", () => {
  it("sizes the printed page to the DK-1202 roll, 62 x 100 mm with no margin", () => {
    expect(nameLabelPrintPageRule).toBe("@page { size: 62mm 100mm; margin: 0; }");
  });

  it("prints only the name, the attendee type and the event", async () => {
    const markup = await render({ event: "event_1", attendee: "attendee_1" });
    expect(markup).toContain("Sample");
    expect(markup).toContain("Attendee");
    expect(markup).toContain("Adult");
    expect(markup).toContain("Synthetic Camp Meeting");
    expect(markup).toContain("Print name label");
    expect(markup).toContain("@page { size: 62mm 100mm; margin: 0; }");
    for (const leaked of ["REG-SECRET99", "1980", "Synthetic allergy note", "Shirt", "shirt_size"]) {
      expect(markup).not.toContain(leaked);
    }
  });

  it("loads only the one registration, active ones only", async () => {
    await render({ event: "event_1", attendee: "attendee_1" });
    expect(dependencies.findAttendeeRegistrationId).toHaveBeenCalledWith("event_1", "attendee_1");
    expect(dependencies.listRegistrations).toHaveBeenCalledWith("event_1", {
      statuses: ["SUBMITTED", "CONFIRMED"],
      registrationIds: ["registration_1"],
    });
  });

  it("is refused without check-in permission, and loads nothing", async () => {
    dependencies.resolveEventContext.mockResolvedValue({
      event: { id: "event_1", name: "Synthetic Camp Meeting" },
      permissions: ["VIEW_REPORTS"],
    });
    const markup = await render({ event: "event_1", attendee: "attendee_1" });
    expect(markup).toContain("Name label printing is restricted");
    expect(markup).not.toContain("Sample");
    expect(dependencies.findAttendeeRegistrationId).not.toHaveBeenCalled();
    expect(dependencies.listRegistrations).not.toHaveBeenCalled();
  });

  it("says so and offers no print button for an attendee of another event or a missing id", async () => {
    dependencies.findAttendeeRegistrationId.mockResolvedValue(null);
    const other = await render({ event: "event_1", attendee: "attendee_elsewhere" });
    expect(other).toContain("No name label to print");
    expect(other).not.toContain("Print name label</button>");
    expect(dependencies.listRegistrations).not.toHaveBeenCalled();
    const none = await render({ event: "event_1" });
    expect(none).toContain("No name label to print");
  });

  it("finds no label for a person who is not on the loaded registration (a cancelled one is not loaded)", async () => {
    dependencies.listRegistrations.mockResolvedValue([]);
    const markup = await render({ event: "event_1", attendee: "attendee_1" });
    expect(markup).toContain("No name label to print");
  });

  it("builds a label only for the requested attendee", () => {
    const labels = buildBadgeLabels([registration as never]);
    expect(buildNameLabel(labels, "attendee_1", "Event")).toEqual({
      firstName: "Sample",
      lastName: "Attendee",
      attendeeTypeLabel: "Adult",
      eventName: "Event",
    });
    expect(buildNameLabel(labels, "someone_else", "Event")).toBeNull();
  });

  it("fits the size to the longest unbroken part, so a single long word is not split early", () => {
    expect(nameLabelFitChars("Sample")).toBe(6);
    expect(nameLabelFitChars("")).toBe(1);
    // One word: fitted to its whole length (it only splits past what a line holds at the smallest size).
    expect(nameLabelFitChars("Bartholomewjameson")).toBe(18);
    // Breaks at the hyphen, so the fit is the longer half, not the whole name.
    expect(nameLabelFitChars("Maximiliana-Guadalupe")).toBe(12);
    // Three lines are allowed: longest part "Featherstonehaugh-" (18).
    expect(nameLabelFitChars("Featherstonehaugh-Montgomery Wellington")).toBe(18);
    const css = readFileSync(join(process.cwd(), "app/(workspace)/check-in/name-label/name-label.module.css"), "utf8");
    expect(css).toMatch(/overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/line-height:\s*1\.35/);
    expect(css).toMatch(/-webkit-line-clamp:\s*3/);
  });

  it("keeps the 14 pt text floor and a box shorter than the page", () => {
    const css = readFileSync(join(process.cwd(), "app/(workspace)/check-in/name-label/name-label.module.css"), "utf8");
    expect(css).toMatch(/width:\s*62mm/);
    expect(css).toMatch(/height:\s*99mm/);
    expect(css).not.toMatch(/font-size:\s*(?:[0-9.]+pt|max\([^)]*,\s*(?:[0-9]|1[01])pt)/);
  });
});

describe("Print name label link (#894)", () => {
  it("opens the label page for that person in a new tab, naming the person", () => {
    const markup = renderToStaticMarkup(NameLabelLink({ eventId: "event 1", attendeeId: "a&1", name: "Sample Attendee" }));
    expect(markup).toContain('href="/check-in/name-label?event=event%201&amp;attendee=a%261"');
    expect(markup).toContain('target="_blank"');
    expect(markup).toContain('aria-label="Print name label for Sample Attendee (opens in a new tab)"');
  });

  it("is on the check-in selected panel and the scanner result, not the staff-run station", () => {
    const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");
    expect(read("components/check-in-selected-panel.tsx")).toContain("<NameLabelLink");
    expect(read("components/check-in-scanner.tsx")).toContain("<NameLabelLink");
    expect(read("components/check-in-station.tsx")).not.toContain("NameLabelLink");
    expect(read("components/check-in-station-gate.tsx")).not.toContain("NameLabelLink");
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { minorStatusAt, personAgeFromAnswers } from "@/modules/guardian-authority/domain";
import {
  badgeTemplateIds,
  badgeTemplates,
  normalizeBadgeStartingPosition,
  normalizeBadgeTemplate,
  paginateBadgeLabels,
} from "@/modules/checkin/badge-labels";
import {
  buildWristbandLabels,
  wristbandDisplayName,
  WRISTBAND_NAME_MAX_CHARS,
  type WristbandLabel,
} from "@/modules/checkin/wristband-labels";
import {
  CAFE_PLACEHOLDER_PAYLOAD,
  CAFE_REFERENCE_CONFIGURED,
  cafeReferenceFor,
} from "@/modules/checkin/wristband-cafe-reference";
import type { RegistrationRecord } from "@/modules/registrations/repository";

const EVENT_DATE = "2026-07-20";

function registration(
  attendees: Array<{ id: string; first: string; last: string; responses: Record<string, unknown> }>,
  confirmationCode = "REG-1",
) {
  return {
    id: `registration-${confirmationCode}`,
    confirmationCode,
    attendees: attendees.map((attendee) => ({
      id: attendee.id,
      attendeeType: "Child",
      firstName: attendee.first,
      lastName: attendee.last,
      responses: attendee.responses,
    })),
  } as unknown as RegistrationRecord;
}

const names = (registrations: RegistrationRecord[]) => (
  buildWristbandLabels(registrations, EVENT_DATE, ageStatus).labels.map((label) => label.name)
);

const ageStatus = (answers: Record<string, unknown>, eventDate: string, underAge: number) =>
  minorStatusAt(personAgeFromAnswers(answers), eventDate, underAge).status;

describe("wristband age cutoff on the event date (#683)", () => {
  it("includes a child who turns 12 the day after the event date and excludes one who turned 12 on it", () => {
    const set = names([registration([
      { id: "a1", first: "Almost", last: "Twelve", responses: { birth_date: "2014-07-21" } },
      { id: "a2", first: "Just", last: "Twelve", responses: { birth_date: "2014-07-20" } },
      { id: "a3", first: "Eleven", last: "Old", responses: { birth_date: "2014-12-31" } },
      { id: "a4", first: "Teen", last: "Ager", responses: { birth_date: "2012-01-01" } },
    ])]);
    expect(set).toEqual(["Eleven Old", "Almost Twelve"]);
  });

  it("treats a newborn and a future-day birth as known, but an unreadable date as unknown", () => {
    const set = buildWristbandLabels([registration([
      { id: "b1", first: "Baby", last: "Sample", responses: { date_of_birth: "2026-07-20" } },
      { id: "b2", first: "Bad", last: "Date", responses: { birth_date: "not a date" } },
      { id: "b3", first: "No", last: "Answer", responses: {} },
      { id: "b4", first: "Adult", last: "Sample", responses: { birth_date: "1980-03-04" } },
    ])], EVENT_DATE, ageStatus);
    expect(set.labels.map((label) => label.name)).toEqual(["Baby Sample"]);
    expect(set.unknownAgeCount).toBe(2);
  });

  it("uses a stated age when no birth date was given, and the birth date wins when both exist", () => {
    const set = names([registration([
      { id: "c1", first: "Stated", last: "Ten", responses: { attendee_age: "10" } },
      { id: "c2", first: "Stated", last: "Thirteen", responses: { attendee_age: "13" } },
      { id: "c3", first: "Both", last: "Answers", responses: { birth_date: "2010-01-01", attendee_age: "5" } },
    ])]);
    expect(set).toEqual(["Stated Ten"]);
  });

  it("sorts by last name, first name, then confirmation code", () => {
    const set = names([
      registration([{ id: "d1", first: "Zed", last: "Brown", responses: { birth_date: "2018-01-01" } }], "REG-2"),
      registration([{ id: "d2", first: "Amy", last: "Brown", responses: { birth_date: "2018-01-01" } }], "REG-3"),
      registration([{ id: "d3", first: "Cal", last: "Adams", responses: { birth_date: "2018-01-01" } }], "REG-1"),
    ]);
    expect(set).toEqual(["Cal Adams", "Amy Brown", "Zed Brown"]);
  });
});

describe("wristband names", () => {
  it("collapses whitespace and leaves a normal name alone", () => {
    expect(wristbandDisplayName("  Mary  Ann ", " Sample-Smith ")).toBe("Mary Ann Sample-Smith");
  });

  it("truncates a very long name with an ellipsis at the limit", () => {
    const long = wristbandDisplayName("Alexandrina-Wilhelmina-Constantina", "Featherstonehaugh-Cholmondeley-Marjoribanks");
    expect(Array.from(long).length).toBeLessThanOrEqual(WRISTBAND_NAME_MAX_CHARS);
    expect(long.endsWith("…")).toBe(true);
  });

  it("does not split a character made of two code units", () => {
    const name = wristbandDisplayName("😀".repeat(40), "X");
    expect(Array.from(name)).toHaveLength(WRISTBAND_NAME_MAX_CHARS);
  });

  it("keeps the limit low enough for the 7pt print floor", () => {
    expect(WRISTBAND_NAME_MAX_CHARS).toBeLessThanOrEqual(24);
  });
});

describe("wristband output carries no birth date (#683)", () => {
  it("returns only a name and a QR payload for each label", () => {
    const set = buildWristbandLabels([registration([
      { id: "secret-attendee-id", first: "Quinn", last: "Sample", responses: { birth_date: "2016-05-06", attendee_age: "10" } },
    ], "REG-SECRET")], EVENT_DATE, ageStatus);
    expect(Object.keys(set.labels[0]).sort()).toEqual(["name", "qrPayload"]);
    const json = JSON.stringify(set);
    expect(json).not.toContain("2016");
    expect(json).not.toContain("secret-attendee-id");
    expect(json).not.toContain("REG-SECRET");
  });
});

describe("cafe QR payload placeholder (#683)", () => {
  it("is one clearly named setting that is not configured, and identifies no one", () => {
    expect(CAFE_REFERENCE_CONFIGURED).toBe(false);
    const first = cafeReferenceFor({ attendeeId: "a" });
    const second = cafeReferenceFor({ attendeeId: "b" });
    expect(first).toEqual({ payload: CAFE_PLACEHOLDER_PAYLOAD, configured: false });
    expect(second.payload).toBe(first.payload);
  });

  it("is not an attendee check-in pass or redemption token", () => {
    expect(CAFE_PLACEHOLDER_PAYLOAD).toMatch(/NOT-CONFIGURED/);
    expect(CAFE_PLACEHOLDER_PAYLOAD).not.toMatch(/^(pass|imsda|tok)/i);
  });

  it("marks the whole set as not configured so the sheet cannot be final", () => {
    const set = buildWristbandLabels([registration([
      { id: "e1", first: "Kid", last: "One", responses: { birth_date: "2018-01-01" } },
    ])], EVENT_DATE, ageStatus);
    expect(set.cafeConfigured).toBe(false);
    expect(set.labels[0].qrPayload).toBe(CAFE_PLACEHOLDER_PAYLOAD);
  });
});

describe("Avery Presta 94203 template and pagination (#683)", () => {
  const template = badgeTemplates["avery-presta-94203"];

  it("is a known template with the measured geometry", () => {
    expect(badgeTemplateIds).toContain("avery-presta-94203");
    expect(normalizeBadgeTemplate("avery-presta-94203")).toBe("avery-presta-94203");
    expect(template).toMatchObject({ perSheet: 80, slotWidthIn: 1.75, slotHeightIn: 0.5 });
  });

  it("has CSS that adds up to 8.5 x 11 inches: 4 x 20 labels, 0.3in margins and gaps, 0.5in top and bottom, no row gap", () => {
    const css = readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    const block = css.match(/\.badge-sheet-avery-presta-94203 \{([\s\S]*?)\n\}/)![1];
    const inches = (name: string) => Number(block.match(new RegExp(`${name}:\\s*([0-9.]+)in`))![1]);
    expect(block).toMatch(/grid-template-columns:\s*repeat\(4,\s*1\.75in\)/);
    expect(block).toMatch(/grid-template-rows:\s*repeat\(20,\s*0\.5in\)/);
    expect(inches("--row-gap")).toBe(0);
    expect(2 * inches("--sheet-pad-left") + 4 * template.slotWidthIn + 3 * inches("--col-gap")).toBeCloseTo(8.5, 5);
    expect(2 * inches("--sheet-pad-top") + 20 * template.slotHeightIn).toBeCloseTo(11, 5);
  });

  const labels = (count: number): WristbandLabel[] => Array.from({ length: count }, (_, index) => ({
    name: `Kid ${index + 1}`,
    qrPayload: CAFE_PLACEHOLDER_PAYLOAD,
  }));

  it("accepts start positions 1 to 80 and falls back to 1 otherwise", () => {
    expect(normalizeBadgeStartingPosition("80", 80)).toBe(80);
    expect(normalizeBadgeStartingPosition("81", 80)).toBe(1);
    expect(normalizeBadgeStartingPosition("0", 80)).toBe(1);
  });

  it("puts the first label in slot 1 and the 80th in the last slot of one sheet", () => {
    const sheets = paginateBadgeLabels(labels(80), "avery-presta-94203");
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toHaveLength(80);
    expect(sheets[0][0]?.name).toBe("Kid 1");
    expect(sheets[0][79]?.name).toBe("Kid 80");
  });

  it("starts a second sheet at the 81st label", () => {
    const sheets = paginateBadgeLabels(labels(81), "avery-presta-94203");
    expect(sheets).toHaveLength(2);
    expect(sheets[1][0]?.name).toBe("Kid 81");
    expect(sheets[1].filter(Boolean)).toHaveLength(1);
    expect(sheets[1]).toHaveLength(80);
  });

  it("starts at label 80 and rolls the next label onto a new sheet", () => {
    const sheets = paginateBadgeLabels(labels(2), "avery-presta-94203", 80);
    expect(sheets).toHaveLength(2);
    expect(sheets[0].slice(0, 79).every((slot) => slot === null)).toBe(true);
    expect(sheets[0][79]?.name).toBe("Kid 1");
    expect(sheets[1][0]?.name).toBe("Kid 2");
  });

  it("starts at label 5 and leaves the first four slots empty", () => {
    const sheets = paginateBadgeLabels(labels(3), "avery-presta-94203", 5);
    expect(sheets[0].slice(0, 4)).toEqual([null, null, null, null]);
    expect(sheets[0][4]?.name).toBe("Kid 1");
    expect(sheets[0][6]?.name).toBe("Kid 3");
  });
});

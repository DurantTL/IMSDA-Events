// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { choose, click, flush, mount, submitForm, type Mounted } from "./helpers/dom-render";

// #779 slice 2: place and move from the map's panel. The map sends the Assignments page's own request to the Assignments
// endpoint and shows the server's answer; it checks no placement rule itself.
vi.mock("next/navigation", () => ({ usePathname: () => "/more/lodging/map", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { LodgingCampusMap } from "@/components/lodging-campus-map";
import type { AssignmentWorkspaceView, OccupantCard, PersonCard, UnitCard } from "@/modules/lodging/assignment-view";
import { campHeritageMapLayout } from "@/modules/lodging/map-layout";
import { buildCampusMapView } from "@/modules/lodging/map-model";
import { defaultAssignReason, defaultMoveReason, isUnplacedActive, placementFor, singlePlaceBody, wantedRange } from "@/modules/lodging/placement-request";

const nights = ["2027-06-15", "2027-06-16"];

const unit = (id: string, name: string, extra: Partial<UnitCard> = {}): UnitCard => ({
  eventUnitId: id, key: `k-${id}`, name, kind: "ROOM", isArea: false, floor: 1, groundLevel: true, bathroom: "SHARED", specialUse: false, category: null,
  beds: "2 twin", status: "AVAILABLE", capacity: 2, nightStatuses: [], nightCapacities: [], nightOccupied: [], holdReasons: [], unavailableReason: null, extraBedding: false, occupants: [], ...extra,
}) as UnitCard;

const occupant = (extra: Partial<OccupantCard> = {}): OccupantCard => ({
  assignmentId: "a1", occupantKey: "p1", occupantId: "att1", kind: "ATTENDEE", name: "Pat Sample", registrationCode: "REG-1", firstNight: nights[0]!, lastNight: nights[1]!, people: 1, colorIndex: 0, inactive: false, ...extra,
});

const person = (key: string, name: string, extra: Partial<PersonCard> = {}): PersonCard => ({
  occupantKey: key, occupantId: `id-${key}`, kind: "ATTENDEE", name, registrationId: `r-${key}`, registrationCode: `CODE-${key}`, registrationStatus: "CONFIRMED", active: true, colorIndex: 1, people: 1,
  category: null, roomCount: 1, bringsExtraBedding: false, asksForLodging: true, wantedFirstNight: nights[0]!, wantedLastNight: nights[1]!, wantedNights: 2, placements: [], uncoveredNights: 2, waitlistStatus: null, householdKeys: [], ...extra,
}) as PersonCard;

const placedPat = person("p1", "Pat Sample", { occupantId: "att1", placements: [{ assignmentId: "a1", unitId: "u1", bucketId: null, label: "Moose", firstNight: nights[0]!, lastNight: nights[1]!, people: 1 }], uncoveredNights: 0 });

function workspace(overrides: { moved?: boolean } = {}): AssignmentWorkspaceView {
  const moose = unit("u1", "Moose", { status: overrides.moved ? "AVAILABLE" : "PARTIAL", occupants: overrides.moved ? [] : [occupant()] });
  const elk = unit("u2", "Elk", { status: overrides.moved ? "PARTIAL" : "AVAILABLE", occupants: overrides.moved ? [occupant({ assignmentId: "a2" })] : [] });
  const loon = unit("u3", "Loon", { status: "HELD", holdReasons: ["Speaker"] });
  const star = unit("u4", "Star", { specialUse: true });
  return {
    eventId: "evt_1", propertyName: "Camp Heritage", nights, canSeeSensitive: false,
    buildings: [
      { key: "wildlife-inn", name: "Wildlife Inn", floors: [{ floor: 1, label: "1st floor", units: [moose, elk, loon, star] }] },
      { key: "lakeview-lodge", name: "Lakeview Lodge", floors: [{ floor: 1, label: "1st floor", units: [unit("u5", "Lake 1")] }] },
    ],
    people: [placedPat, person("p2", "Sam Sample"), person("p3", "Quinn Sample", { kind: "PLACEHOLDER", registrationCode: null, people: 2 }), person("p4", "Gone Away", { active: false })],
  } as unknown as AssignmentWorkspaceView;
}

const mapFor = (view: AssignmentWorkspaceView) => buildCampusMapView(view, campHeritageMapLayout);

describe("the shared request builder (#779)", () => {
  it("builds the place payload the Assignments page sends, for the nights the person asked for", () => {
    const placement = placementFor(person("p2", "Sam"), nights, { kind: "UNIT", eventUnitId: "u2" }, "ASSIGN", false);
    expect(singlePlaceBody(placement, defaultAssignReason)).toEqual({
      action: "place", reason: "Assigned by staff",
      placements: [{ occupant: { kind: "ATTENDEE", id: "id-p2" }, place: { kind: "UNIT", eventUnitId: "u2" }, firstNight: nights[0], lastNight: nights[1], mode: "ASSIGN", confirmSpecialUse: false }],
    });
  });
  it("moves with the current placement's nights and the default move reason", () => {
    const placement = placementFor(placedPat, nights, { kind: "UNIT", eventUnitId: "u2" }, "MOVE", true, { first: "2027-06-16", last: "2027-06-16" });
    expect(placement).toMatchObject({ mode: "MOVE", confirmSpecialUse: true, firstNight: "2027-06-16", lastNight: "2027-06-16" });
    expect(defaultMoveReason).toBe("Moved by staff");
  });
  it("falls back to the whole event, and counts as unplaced only active people who ask for lodging with nights left", () => {
    expect(wantedRange({ wantedFirstNight: null, wantedLastNight: null }, nights)).toEqual({ first: nights[0], last: nights[1] });
    expect(isUnplacedActive(person("a", "A"))).toBe(true);
    expect(isUnplacedActive(person("a", "A", { active: false }))).toBe(false);
    expect(isUnplacedActive(placedPat)).toBe(false);
    expect(isUnplacedActive(person("a", "A", { asksForLodging: false }))).toBe(false);
  });
});

describe("the map view model (#779)", () => {
  it("carries the people list exactly as the Assignments view gives it, flags included or not", () => {
    const view = workspace();
    expect(mapFor(view).people).toBe(view.people);
    const sensitive = person("s", "S", { groundFloorNeeded: true });
    expect(mapFor({ ...view, canSeeSensitive: true, people: [sensitive] }).people[0]).toHaveProperty("groundFloorNeeded", true);
    expect(mapFor(view).people.every((entry) => !("groundFloorNeeded" in entry))).toBe(true);
  });
});

describe("placing and moving from the panel (#779)", () => {
  let mounted: Mounted | null = null;
  afterEach(async () => { await mounted?.unmount(); mounted = null; vi.unstubAllGlobals(); });

  const open = async (fetchMock: ReturnType<typeof vi.fn>, view = workspace()) => {
    vi.stubGlobal("fetch", fetchMock);
    mounted = await mount(createElement(LodgingCampusMap, { map: mapFor(view), eventId: "evt_1" }));
    const row = [...mounted.container.querySelectorAll("button")].find((button) => button.textContent?.includes("Wildlife Inn") && button.getAttribute("aria-label") === null)!;
    await click(row);
    return mounted.container;
  };
  const byText = (container: HTMLElement, text: string) => [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === text) as HTMLButtonElement;
  const ok = (body: unknown) => vi.fn(async () => ({ ok: true, json: async () => body }));

  it("has a place button for rooms that can take people, none for held rooms, and a move button per placed person", async () => {
    const container = await open(ok({}));
    expect(byText(container, "Place a guest in Moose")).toBeTruthy();
    expect(byText(container, "Place a guest in Loon")).toBeUndefined();
    expect(byText(container, "Move Pat Sample to another room")).toBeTruthy();
  });

  it("lists only people still to place, named as Assignments names them, and posts the place request to the Assignments endpoint", async () => {
    const result = { result: {}, workspace: { ...workspace(), people: [placedPat, { ...person("p2", "Sam Sample"), placements: [{ assignmentId: "a9", unitId: "u2", bucketId: null, label: "Elk", firstNight: nights[0], lastNight: nights[1], people: 1 }], uncoveredNights: 0 }] } };
    const fetchMock = ok(result);
    const container = await open(fetchMock);
    await click(byText(container, "Place a guest in Elk"));
    const select = container.querySelector<HTMLSelectElement>("#place-u2")!;
    expect([...select.options].map((option) => option.textContent)).toEqual(["Choose a guest", "Sam Sample (CODE-p2)", "Quinn Sample (expected) x2"]);
    await choose(select, "p2");
    await submitForm(select.closest("form")!);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe("/api/events/evt_1/lodging/assignments");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      action: "place", reason: "Assigned by staff",
      placements: [{ occupant: { kind: "ATTENDEE", id: "id-p2" }, place: { kind: "UNIT", eventUnitId: "u2" }, firstNight: nights[0], lastNight: nights[1], mode: "ASSIGN", confirmSpecialUse: false }],
    });
    const live = container.querySelector('section [role="status"]')!;
    expect(live.textContent).toBe("Sam Sample placed in Elk.");
    expect(container.querySelector("#place-u2")).toBeNull();
  });

  it("moves with MOVE mode over the current nights, lists rooms in every building with status, and refreshes the map from the reply", async () => {
    const fetchMock = ok({ result: {}, workspace: workspace({ moved: true }) });
    const container = await open(fetchMock);
    await click(byText(container, "Move Pat Sample to another room"));
    const select = container.querySelector<HTMLSelectElement>("#move-a1-room")!;
    const labels = [...select.options].map((option) => [option.textContent, option.disabled]);
    expect(labels).toEqual([["Choose a room", true], ["Elk, Available", false], ["Loon, Held", true], ["Star, Available", false], ["Lake 1, Available", false]]);
    await choose(select, "u2");
    await submitForm(select.closest("form")!);
    await flush();
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body).toEqual({
      action: "place", reason: "Moved by staff",
      placements: [{ occupant: { kind: "ATTENDEE", id: "att1" }, place: { kind: "UNIT", eventUnitId: "u2" }, firstNight: nights[0], lastNight: nights[1], mode: "MOVE", confirmSpecialUse: false }],
    });
    expect(container.querySelector('section [role="status"]')!.textContent).toBe("Pat Sample moved.");
    // The reply shows Pat in Elk now, and Moose empty.
    expect(container.textContent).toContain("No one placed for this event.");
    expect(container.querySelector('[aria-label="Placed in Elk"]')?.textContent).toContain("Pat Sample");
  });

  it("shows the server's message as it is, keeps the form open and changes nothing on the map", async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, json: async () => ({ message: "Elk is full on June 16." }) }));
    const container = await open(fetchMock);
    await click(byText(container, "Place a guest in Elk"));
    const select = container.querySelector<HTMLSelectElement>("#place-u2")!;
    await choose(select, "p2");
    await submitForm(select.closest("form")!);
    await flush();
    expect(container.querySelector('section [role="status"]')!.textContent).toBe("Elk is full on June 16.");
    expect(container.querySelector("#place-u2")).not.toBeNull();
    expect(container.querySelector('[aria-label="Placed in Elk"]')).toBeNull();
  });

  it("shows the extra-bedding warning the way Assignments words it", async () => {
    const fetchMock = ok({ result: { warnings: [{ unitName: "Elk", beds: 2, people: 3 }] }, workspace: workspace() });
    const container = await open(fetchMock);
    await click(byText(container, "Place a guest in Elk"));
    const select = container.querySelector<HTMLSelectElement>("#place-u2")!;
    await choose(select, "p3");
    await submitForm(select.closest("form")!);
    await flush();
    expect(container.querySelector('section [role="status"]')!.textContent).toBe("Quinn Sample placed in Elk. Warning: Elk has 3 people for 2 beds; the party is bringing extra bedding.");
  });

  it("asks before a special-use room, and sends nothing when staff decline", async () => {
    const fetchMock = ok({ result: {}, workspace: workspace() });
    const container = await open(fetchMock);
    await click(byText(container, "Place a guest in Star"));
    const select = container.querySelector<HTMLSelectElement>("#place-u4")!;
    await choose(select, "p2");
    await submitForm(select.closest("form")!);
    await flush();
    expect(document.body.textContent).toContain("Star is a special-use room");
    expect(fetchMock).not.toHaveBeenCalled();
    await click([...document.querySelectorAll("button")].find((button) => button.textContent === "Yes, place them there")!);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body).placements[0].confirmSpecialUse).toBe(true);
    await act(async () => {});
  });
});

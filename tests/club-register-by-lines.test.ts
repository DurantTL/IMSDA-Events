import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({ getPrisma: vi.fn(), getServerEnv: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: dependencies.getServerEnv }));
vi.mock("@/lib/prisma", () => ({ getPrisma: dependencies.getPrisma }));

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClubRegisterByLines } from "@/components/club-register-by-lines";
import { closesSuffix, locationRegisterByLines, registerByPhrase, sharedRegisterByDate } from "@/modules/club-registrations/register-by";
import { clubEventRegistrationSteps, locationRegisterByDates, type ClubEvent, type ClubEventSummary } from "@/modules/club-registrations/repository";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const loc = (name: string, registrationClosesOn: string | null, extra: Record<string, unknown> = {}) => ({
  id: name, name, address: null, firstDay: null, lastDay: null, capacity: null, registrationClosesOn, isActive: true, sortOrder: 0, ...extra,
});
const clubEvent = (registrationClosesOn: string | null) => ({
  startsAt: new Date("2027-04-10T15:00:00Z"), endsAt: new Date("2027-04-12T15:00:00Z"), timezone: "America/Chicago",
  isPublished: true, archivedAt: null, lifecycleState: null, registrationOpensOn: null, registrationClosesOn, waitlistEnabled: false, lastDay: "2027-04-12",
}) as unknown as ClubEvent;

describe("per-location register-by (display only)", () => {
  it("shows each location's own date, falling back to the event's date", () => {
    const rows = locationRegisterByDates(clubEvent("2027-03-15"), [loc("Camp B", "2027-03-01", { sortOrder: 2 }), loc("Camp A", null, { sortOrder: 1 })] as never, new Date());
    expect(rows).toEqual([{ name: "Camp A", closesOn: "2027-03-15" }, { name: "Camp B", closesOn: "2027-03-01" }]);
    expect(locationRegisterByLines({ registrationClosesOn: "2027-03-15", locationRegisterBy: rows })).toEqual([
      "Camp A: register by March 15, 2027",
      "Camp B: register by March 1, 2027",
    ]);
  });

  it("leaves out closed and inactive locations", () => {
    const rows = locationRegisterByDates(clubEvent("2027-03-15"), [loc("Past", "2026-12-01"), loc("Off", "2027-03-01", { isActive: false }), loc("Open", "2027-03-01")] as never, new Date());
    expect(rows).toEqual([{ name: "Open", closesOn: "2027-03-01" }]);
  });

  it("uses one date when every location closes the same day, or there are no locations", () => {
    const same = [{ name: "A", closesOn: "2027-03-01" }, { name: "B", closesOn: "2027-03-01" }];
    expect(sharedRegisterByDate({ registrationClosesOn: "2027-03-15", locationRegisterBy: same })).toBe("2027-03-01");
    expect(locationRegisterByLines({ registrationClosesOn: "2027-03-15", locationRegisterBy: same })).toEqual([]);
    expect(registerByPhrase({ registrationClosesOn: "2027-03-15", locationRegisterBy: [] })).toBe("Register by March 15, 2027");
    expect(registerByPhrase({ registrationClosesOn: null, locationRegisterBy: [] })).toBeNull();
  });

  it("lists every location for the compact phrase when dates differ", () => {
    expect(registerByPhrase({ registrationClosesOn: null, locationRegisterBy: [{ name: "A", closesOn: "2027-03-01" }, { name: "B", closesOn: "2027-03-08" }] }))
      .toBe("A: register by March 1, 2027 · B: register by March 8, 2027");
  });

  it("keeps per-location lines when any pickable location has no date", () => {
    const rows = locationRegisterByDates(clubEvent(null), [loc("Camp A", "2027-03-01", { sortOrder: 1 }), loc("Camp B", null, { sortOrder: 2 })] as never, new Date());
    expect(rows).toEqual([{ name: "Camp A", closesOn: "2027-03-01" }, { name: "Camp B", closesOn: null }]);
    const event = { registrationClosesOn: null, locationRegisterBy: rows };
    expect(sharedRegisterByDate(event)).toBeNull();
    expect(locationRegisterByLines(event)).toEqual(["Camp A: register by March 1, 2027", "Camp B: no deadline set"]);
    expect(closesSuffix(event)).toBe("");
  });

  it("renders the lines only when dates differ", () => {
    const differing = { registrationClosesOn: null, locationRegisterBy: [{ name: "A", closesOn: "2027-03-01" }, { name: "B", closesOn: "2027-03-08" }] };
    const html = renderToStaticMarkup(createElement(ClubRegisterByLines, { event: differing }));
    expect(html).toContain("A: register by March 1, 2027");
    expect(html).toContain("B: register by March 8, 2027");
    expect(renderToStaticMarkup(createElement(ClubRegisterByLines, { event: { registrationClosesOn: "2027-03-01", locationRegisterBy: [] } }))).toBe("");
  });

  it("gives the overview a closes-on tail only for one shared date", () => {
    expect(closesSuffix({ registrationClosesOn: "2027-03-15", locationRegisterBy: [] })).toBe(" · closes March 15, 2027");
    expect(closesSuffix({ registrationClosesOn: null, locationRegisterBy: [] })).toBe("");
  });

  it("drops the single date from the next-step text when locations differ", () => {
    const base = {
      id: "e1", name: "Spring Camporee", phase: "OPEN", available: true, registration: null, draft: null,
      registrationClosesOn: "2027-03-15",
    };
    const differing = { ...base, locationRegisterBy: [{ name: "A", closesOn: "2027-03-01" }, { name: "B", closesOn: "2027-03-08" }] } as unknown as ClubEventSummary;
    const same = { ...base, locationRegisterBy: [{ name: "A", closesOn: "2027-03-01" }] } as unknown as ClubEventSummary;
    expect(clubEventRegistrationSteps([differing], "/b")[0]!.text).toBe("Register for Spring Camporee.");
    expect(clubEventRegistrationSteps([same], "/b")[0]!.text).toBe("Register for Spring Camporee by March 1, 2027.");
  });
});

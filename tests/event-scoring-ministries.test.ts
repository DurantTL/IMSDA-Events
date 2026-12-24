import { beforeEach, describe, expect, it, vi } from "vitest";

/** What Camporee scoring reads and lists for an Area Coordinator, with synthetic data. */
const mocks = vi.hoisted(() => ({
  moduleFindUnique: vi.fn(),
  registrations: vi.fn(),
  visibleClubIds: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/organizations/area-coordinators", () => ({ areaCoordinatorVisibleClubIds: mocks.visibleClubIds, currentAreaCoordinator: vi.fn(), isAreaCoordinator: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    event: { findFirst: async () => ({ id: "event-1", name: "Synthetic Camporee" }) },
    eventModule: { findUnique: mocks.moduleFindUnique },
    eventScoringState: { findUnique: async () => null },
    scoredActivity: { findMany: async () => [{ id: "race", name: "Race", kind: "CLUB", unit: "POINTS", higherWins: true, ribbonMode: "PLACES", ribbonPlaces: 3, ribbonBands: [] }] },
    activityScore: {
      findMany: async () => [
        { scoredEventId: "race", subjectId: "club-a", organizationId: "club-a", valueHundredths: 900 },
        { scoredEventId: "race", subjectId: "club-b", organizationId: "club-b", valueHundredths: 500 },
      ],
    },
    clubEventRegistration: { findMany: mocks.registrations },
  }),
}));

import { loadEventScoringView } from "@/modules/event-scoring/service";

const coordinator = { kind: "area-coordinator" as const, accountId: "acct-1" };
const registration = (organizationId: string, name: string) => ({
  organizationId,
  organization: { name },
  registration: {
    publicFormSubmission: { responses: {} },
    attendees: [{ id: `${organizationId}-1`, formResponses: { attendee_type: "Pathfinder" }, profileSnapshot: {}, person: { firstName: name, lastName: "Sample" } }],
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.moduleFindUnique.mockResolvedValue({ id: "m1" });
  mocks.registrations.mockResolvedValue([registration("club-a", "Eagles"), registration("club-b", "Falcons")]);
  mocks.visibleClubIds.mockResolvedValue(["club-b"]);
});

describe("Camporee scoring for an Area Coordinator", () => {
  it("lists the clubs, people and scores of their ministries, keeping each overall place", async () => {
    const view = await loadEventScoringView("event-1", coordinator);
    expect(view.clubs.map((club) => club.name)).toEqual(["Falcons"]);
    expect(view.people.map((person) => person.organizationId)).toEqual(["club-b"]);
    expect(view.entries.map((entry) => entry.subjectId)).toEqual(["club-b"]);
    expect(view.results.events[0]!.rows.map((row) => [row.subjectId, row.rank])).toEqual([["club-b", 2]]);
    expect(view.otherClubsHidden).toBe(true);
  });

  it("reads no club or person while the tool is off", async () => {
    mocks.moduleFindUnique.mockResolvedValue(null);
    const view = await loadEventScoringView("event-1", coordinator);
    expect(mocks.registrations).not.toHaveBeenCalled();
    expect(view).toMatchObject({ enabled: false, clubs: [], people: [], entries: [] });
  });
});

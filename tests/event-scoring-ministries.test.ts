import { beforeEach, describe, expect, it, vi } from "vitest";

/** What Camporee scoring reads and lists for an Area Coordinator, with synthetic data. */
const mocks = vi.hoisted(() => ({
  moduleFindUnique: vi.fn(),
  registrations: vi.fn(),
  visibleClubIds: vi.fn(),
  scores: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

const race = vi.hoisted(() => ({ id: "race", name: "Race", kind: "CLUB", unit: "POINTS", higherWins: true, ribbonMode: "PLACES", ribbonPlaces: 3, ribbonBands: [] }));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/organizations/area-coordinators", () => ({ areaCoordinatorToolClubIds: mocks.visibleClubIds, currentAreaCoordinator: async () => ({ id: "acct-1" }), isAreaCoordinator: async () => true }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => {
  const client = {
    event: { findFirst: async () => ({ id: "event-1", name: "Synthetic Camporee" }) },
    eventModule: { findUnique: mocks.moduleFindUnique },
    eventScoringState: { findUnique: async () => null },
    scoredActivity: {
      findMany: async () => [race],
      findFirst: async ({ where }: { where: { id?: string | { not: string } } }) => (typeof where.id === "string" ? { ...race, inspectionKind: null, _count: { scores: 2 } } : null),
      update: mocks.update,
      delete: mocks.remove,
    },
    activityScore: { findMany: mocks.scores, findUnique: async () => null },
    clubEventRegistration: { findMany: mocks.registrations },
    $executeRaw: async () => 1,
    $transaction: async (work: (tx: unknown) => unknown): Promise<unknown> => work(client),
  };
  return { getPrisma: () => client };
});

import { applyEventScoringAction, loadEventScoringView } from "@/modules/event-scoring/service";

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
  mocks.scores.mockResolvedValue([
    { scoredEventId: "race", subjectId: "club-a", organizationId: "club-a", valueHundredths: 900 },
    { scoredEventId: "race", subjectId: "club-b", organizationId: "club-b", valueHundredths: 500 },
  ]);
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

const change = { action: "saveScoredEvent" as const, scoredEvent: { id: "race", name: "Canoe race", kind: "CLUB" as const, unit: "POINTS" as const, higherWins: true, ribbonMode: "PLACES" as const, ribbonPlaces: 1, ribbonBands: [] } };
const removal = { action: "deleteScoredEvent" as const, id: "race" };

describe("changing and removing a scored event", () => {
  it("is for staff once the event holds another ministry's scores", async () => {
    const view = await loadEventScoringView("event-1", coordinator);
    expect(view.scoredEvents[0]).toMatchObject({ scoreCount: 1, canChange: false });
    for (const action of [change, removal]) {
      await expect(applyEventScoringAction(coordinator, "event-1", action))
        .rejects.toMatchObject({ code: "NOT_PERMITTED", message: "Staff change a scored event that holds other clubs' scores." });
    }
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    await applyEventScoringAction({ kind: "staff", userId: "u-1", administrator: true }, "event-1", removal);
    expect(mocks.remove).toHaveBeenCalledTimes(1);
  });

  it("stays with the coordinator while every score is their clubs'", async () => {
    mocks.scores.mockResolvedValue([{ scoredEventId: "race", subjectId: "club-b", organizationId: "club-b", valueHundredths: 500 }]);
    await applyEventScoringAction(coordinator, "event-1", change);
    await applyEventScoringAction(coordinator, "event-1", removal);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.remove).toHaveBeenCalledTimes(1);
  });

  it("takes no score for a club outside the coordinator's ministry", async () => {
    await expect(applyEventScoringAction(coordinator, "event-1", { action: "saveScore", entry: { scoredEventId: "race", subjectId: "club-a", value: "3" } }))
      .rejects.toMatchObject({ code: "INVALID" });
  });
});

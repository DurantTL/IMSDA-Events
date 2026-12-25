import { beforeEach, describe, expect, it, vi } from "vitest";

/** What the Baptism follow-up page reads for a one-ministry coordinator, with synthetic data. */
const mocks = vi.hoisted(() => ({
  moduleFindUnique: vi.fn(),
  names: vi.fn(),
  registrations: vi.fn(),
  toolClubIds: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/organizations/area-coordinators", () => ({
  areaCoordinatorToolClubIds: mocks.toolClubIds, areaCoordinatorClubKinds: async () => ["ADVENTURER"], currentAreaCoordinator: vi.fn(), isAreaCoordinator: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    event: { findFirst: async () => ({ id: "event-1", name: "Synthetic Camporee" }) },
    eventModule: { findUnique: mocks.moduleFindUnique },
    baptismFollowUpSetting: { findUnique: async () => ({ leadEmails: ["lead@example.test"] }) },
    baptismFollowUp: { findMany: mocks.names },
    clubEventRegistration: { findMany: mocks.registrations },
    organization: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id, name: id, parentOrganizationId: null })),
    },
  }),
}));

import { loadBaptismFollowUpPage } from "@/modules/baptism-follow-up/settings";

const coordinator = { kind: "area-coordinator" as const, accountId: "acct-1" };
const name = (organizationId: string) => ({ id: `row-${organizationId}`, organizationId, displayName: `Child of ${organizationId}`, notifiedAt: new Date("2027-01-01T00:00:00Z"), pastorNotified: false, followedUpAt: null, followUpNote: null });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.moduleFindUnique.mockResolvedValue({ id: "m1" });
  mocks.names.mockResolvedValue([name("pathfinders"), name("adventurers")]);
  mocks.registrations.mockResolvedValue([{ organizationId: "pathfinders" }, { organizationId: "adventurers" }]);
  mocks.toolClubIds.mockImplementation(async (_viewer: unknown, ids: string[]) => ids.filter((id) => id === "adventurers"));
});

describe("the Baptism follow-up page for a one-ministry coordinator", () => {
  it("lists that ministry's clubs and names only, and leaves the lead addresses to staff", async () => {
    const page = await loadBaptismFollowUpPage("event-1", coordinator);
    expect(page.clubs.map((club) => [club.organizationId, club.names.map((entry) => entry.displayName)])).toEqual([["adventurers", ["Child of adventurers"]]]);
    expect(page).toMatchObject({ canSetLeads: false, leadEmails: [], hasLead: true });
  });

  it("reads no club or name while the tool is off", async () => {
    mocks.moduleFindUnique.mockResolvedValue(null);
    await expect(loadBaptismFollowUpPage("event-1", coordinator)).resolves.toMatchObject({ enabled: false, clubs: [] });
    expect(mocks.names).not.toHaveBeenCalled();
    expect(mocks.registrations).not.toHaveBeenCalled();
  });
});

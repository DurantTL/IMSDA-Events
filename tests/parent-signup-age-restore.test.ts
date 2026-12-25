/** A parent sign-up approval that does not go through leaves the roster as it was. Synthetic values only. */
import { beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ memberUpdate: vi.fn(async () => ({})), rosterUpdate: vi.fn(async () => ({})) }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    clubRosterMember: {
      findFirst: async () => ({ id: "member-1" }),
      findUniqueOrThrow: async () => ({ status: "ACTIVE", gender: "FEMALE", sealedBirthDate: null, reportedAge: 11, person: { firstName: "Sample", lastName: "Child" } }),
      update: mocks.memberUpdate,
    },
    clubEventRegistration: { findMany: async () => [], findUnique: async () => null },
    clubRegistrationDraft: { findMany: async () => [] },
  }),
}));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDate: (value: string) => value }));
vi.mock("@/modules/club-rosters/repository", () => ({
  updateRosterMember: mocks.rosterUpdate, addRosterMember: vi.fn(), removeRosterMember: vi.fn(), findRosterNameMatches: async () => [],
}));
vi.mock("@/modules/club-teams/settings-repository", () => ({ getTeamSettings: async () => null }));
vi.mock("@/modules/honors/enrollment-repository", () => ({ loadOfferings: async () => [], setClassSelections: vi.fn() }));
vi.mock("@/modules/parent-signups/class-rules", () => ({ classProblems: async () => [] }));
vi.mock("@/modules/club-registrations/repository", () => ({
  requireClubEventForClub: async () => ({ startsAt: new Date("2027-05-01T12:00:00Z"), timezone: "America/Chicago" }),
  getClubEventWorkspace: async () => ({ draft: null, roster: [], problem: null, event: { phase: "OPEN" }, directory: { prefillResponses: {} } }),
  saveClubRegistrationDraft: async () => { throw new Error("The draft could not be saved."); },
  recordFromJson: () => ({}),
  amendClubRegistration: vi.fn(),
  ClubRegistrationError: class extends Error {},
}));

beforeAll(async () => { await import("@/modules/parent-signups/apply"); }, 60_000);

describe("an approval that fails after the roster was updated", () => {
  it("removes the birth date it filled in and returns the reported age", async () => {
    const { applySubmission } = await import("@/modules/parent-signups/apply");
    const submission = {
      organizationId: "club-1", eventId: "event-1", invitationId: null, rosterMemberId: "member-1",
      childFirstName: "Sample", childLastName: "Child", sealedBirthDate: "2016-01-15", gender: "FEMALE",
      classOfferingIds: [], appliedClassOfferingIds: [], answers: {},
    };
    await expect(applySubmission(submission as never, { accountId: "account-1" }, {})).rejects.toThrow("The draft could not be saved.");
    expect(mocks.rosterUpdate).toHaveBeenNthCalledWith(1, "club-1", "member-1", { birthDate: "2016-01-15" }, { accountId: "account-1" }, expect.any(Date));
    expect(mocks.memberUpdate).toHaveBeenCalledWith({ where: { id: "member-1" }, data: { sealedBirthDate: null, reportedAge: 11 } });
  });
});

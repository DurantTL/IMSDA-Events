/**
 * Parent sign-up approval for a child already registered: classes are saved from what the approval read, and when the
 * registration change is then refused, that refusal is what comes back. Synthetic values only.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ setClasses: vi.fn(), amend: vi.fn(), logError: vi.fn() }));
const attendee = { attendeeId: "attendee-1", clubRosterMemberId: "member-1", firstName: "Sam", lastName: "Sample", ageOnEventDate: 1, responses: {} };

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", async (original) => ({ ...(await original<object>()), logError: mocks.logError }));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    clubRosterMember: {
      findFirst: async () => ({ id: "member-1" }),
      findUniqueOrThrow: async () => ({ status: "ACTIVE", gender: "FEMALE", sealedBirthDate: "sealed", person: { firstName: "Sam", lastName: "Sample" } }),
    },
    clubEventRegistration: {
      findMany: async () => [{ organizationId: "club-1", teamKey: "", teamName: "", registration: { attendees: [{ id: "attendee-1", profileSnapshot: { clubRosterMemberId: "member-1" }, formResponses: {} }] } }],
    },
    clubRegistrationDraft: { findMany: async () => [] },
    honorEnrollment: { findMany: async () => [{ registrationAttendeeId: "attendee-1", offeringId: "knots" }] },
  }),
}));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDate: () => "2014-05-01" }));
vi.mock("@/modules/club-teams/settings-repository", () => ({ getTeamSettings: async () => null }));
vi.mock("@/modules/honors/enrollment-repository", () => ({ loadOfferings: async () => [], setClassSelections: mocks.setClasses }));
vi.mock("@/modules/parent-signups/class-rules", () => ({ classProblems: async () => [] }));
vi.mock("@/modules/communications/messaging-repository", () => ({ processQueuedMessageIdsAfterCommit: async () => undefined }));
vi.mock("@/modules/club-registrations/repository", () => ({
  recordFromJson: (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}),
  requireClubEventForClub: async () => ({ startsAt: new Date("2027-01-23T15:00:00Z"), timezone: "America/Chicago" }),
  getClubEventWorkspace: async () => ({
    teams: { multiple: false }, roster: [], event: { edit: { open: true } },
    registration: { status: "SUBMITTED", updatedAt: "2026-12-01T00:00:00.000Z", teamKey: "", attendees: [attendee] },
  }),
  amendClubRegistration: mocks.amend,
  saveClubRegistrationDraft: vi.fn(),
  ClubRegistrationError: class extends Error {},
}));

beforeAll(async () => { await import("@/modules/parent-signups/apply"); }, 60_000);
beforeEach(() => { vi.resetAllMocks(); });

const approve = async () => {
  const { applySubmission } = await import("@/modules/parent-signups/apply");
  return applySubmission({
    organizationId: "club-1", eventId: "event-1", invitationId: null, rosterMemberId: "member-1", sealedBirthDate: "sealed",
    childFirstName: "Sam", childLastName: "Sample", gender: "FEMALE", answers: {}, classOfferingIds: ["birds"], appliedClassOfferingIds: ["knots"],
  } as never, { accountId: "director-1" } as never, {} as never);
};

describe("an approval whose registration change is refused", () => {
  it("saves classes from what it read, puts them back, and reports the refusal", async () => {
    mocks.amend.mockRejectedValue(new Error("The registration change was refused."));
    await expect(approve()).rejects.toThrow("The registration change was refused.");
    const picks = mocks.setClasses.mock.calls.map((call) => [call[3], call[6]]);
    expect(picks).toEqual([
      [{ "attendee-1": ["birds"] }, { "attendee-1": ["knots"] }],
      [{ "attendee-1": ["knots"] }, { "attendee-1": ["birds"] }],
    ]);
  });

  it("still reports the refusal when putting the classes back fails, and logs that", async () => {
    mocks.amend.mockRejectedValue(new Error("The registration change was refused."));
    const undo = new Error("The classes changed.");
    mocks.setClasses.mockResolvedValueOnce(undefined).mockRejectedValueOnce(undo);
    await expect(approve()).rejects.toThrow("The registration change was refused.");
    expect(mocks.logError).toHaveBeenCalledWith(expect.stringContaining("put the classes back"), undo, { organizationId: "club-1", eventId: "event-1" });
  });
});

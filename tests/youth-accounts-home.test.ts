// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentAttendee: vi.fn(),
  accountNeedsSecondStep: vi.fn(),
  grantFindUnique: vi.fn(),
  currentStaffActingContext: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ areaCoordinatorGrant: { findUnique: mocks.grantFindUnique } }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ requireAttendeeSignInStep: vi.fn() }));
vi.mock("@/modules/attendee-accounts/mfa-service", () => ({ getAttendeeMfaStatus: vi.fn(async () => ({ status: "NONE" })) }));
vi.mock("@/modules/attendee-accounts/two-step-status", () => ({ accountHasTwoStepOn: async () => false }));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({ listRegistrationsForVerifiedEmail: vi.fn(async () => []) }));
vi.mock("@/modules/club-imports/invites", () => ({ listInvitesForAccount: vi.fn(async () => []), inviteJustAccepted: async () => false, acceptOpenInvitesForAccount: vi.fn(async () => []) }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: vi.fn(async () => []) }));
vi.mock("@/modules/organizations/area-coordinator-invites", () => ({ listAreaCoordinatorInvitesForAccount: vi.fn(async () => []) }));
vi.mock("@/components/club-invite-accept", () => ({ ClubInviteAccept: () => null, AreaCoordinatorInviteAccept: () => null }));
vi.mock("@/components/instructor-invite-accept", () => ({ InstructorInviteAccept: () => null }));
vi.mock("@/modules/honors/instructor-repository", () => ({ listInstructorInvitesForAccount: vi.fn(async () => []), accountIsInstructor: vi.fn(async () => false) }));
vi.mock("@/components/area-coordinator-card", () => ({
  AreaCoordinatorCardSection: function AreaCoordinatorCardSection() { return null; },
  AreaCoordinatorCardSkeleton: function AreaCoordinatorCardSkeleton() { return null; },
}));

import { acceptOpenInvitesForAccount, listInvitesForAccount } from "@/modules/club-imports/invites";
import { listInstructorInvitesForAccount } from "@/modules/honors/instructor-repository";
import { listAreaCoordinatorInvitesForAccount } from "@/modules/organizations/area-coordinator-invites";
import AttendeeAccountOverviewPage from "@/app/(public)/account/(portal)/page";

const account = { id: "acct-1", displayName: "Synthetic Coordinator", verifiedEmail: "coordinator@example.test" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.grantFindUnique.mockResolvedValue(null);
});

describe("account home and role invites", () => {
  it("neither accepts nor looks up invites for a youth account", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { ...account, minorYouth: true }, via: "attendee", sessionId: "s1" });
    await AttendeeAccountOverviewPage();
    for (const read of [acceptOpenInvitesForAccount, listInvitesForAccount, listAreaCoordinatorInvitesForAccount, listInstructorInvitesForAccount]) {
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("still does both for an ordinary account", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account, via: "attendee", sessionId: "s1" });
    await AttendeeAccountOverviewPage();
    expect(acceptOpenInvitesForAccount).toHaveBeenCalled();
    expect(listInvitesForAccount).toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), getClubEventRecords: vi.fn(), writeAuditLog: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/reporting/club-event-reports-repository", () => ({ getClubEventRecords: mocks.getClubEventRecords }));

import { getFormTemplate } from "@/modules/forms/definition";
import { getHonorRosterData } from "@/modules/honors/roster-repository";
import { runClubReport } from "@/modules/reporting/club-report-export";
import { buildClubEventRecord } from "@/modules/reporting/club-event-reports";

/** A shipped form's allergy text and pick-any diet list, as the honor rosters and the club report export read them. */

const definition = getFormTemplate("leadership_weekend")!.definition;
const answers = { food_allergies: "Synthetic peanut", dietary_needs: ["Vegan", "Gluten-free"] };
const expected = "Synthetic peanut; Vegan; Gluten-free";

beforeEach(() => vi.clearAllMocks());

describe("food answers from a real form definition", () => {
  it("reach the honor roster", async () => {
    mocks.getPrisma.mockReturnValue({
      event: { findUnique: vi.fn(async () => ({ id: "e1", name: "Honors", startsAt: new Date(), endsAt: new Date(), timezone: "America/Chicago", location: null })) },
      honorSession: { findMany: vi.fn(async () => []) },
      honorOffering: { findMany: vi.fn(async () => []) },
      clubEventRegistration: { findMany: vi.fn(async () => [{
        organizationId: "club-1", organization: { name: "Synthetic Club" },
        registration: {
          locationId: null, location: null, publicFormSubmission: { formVersion: { definition } },
          attendees: [{ id: "a1", profileSnapshot: { firstName: "Alex", lastName: "Test" }, formResponses: answers, checkIns: [] }],
        },
      }]) },
      groupEventRegistration: { findMany: vi.fn(async () => []) },
      clubRosterMember: { findMany: vi.fn(async () => []) },
      honorEnrollment: { findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
      honorClassWaitlistEntry: { groupBy: vi.fn(async () => []) },
      eventLocation: { findMany: vi.fn(async () => []) },
    });
    const data = await getHonorRosterData("e1", { includeDietary: true });
    expect(data!.attendees[0]!.dietary).toBe(expected);
  });

  it("reach the club report export", async () => {
    const club = buildClubEventRecord({
      organizationId: "club-1", organizationName: "Synthetic Club", sponsoringChurch: null, registrationId: "r1",
      confirmationCode: "ABC", status: "CONFIRMED", submittedAt: null, registrationResponses: {},
      attendees: [{ id: "a1", firstName: "Alex", lastName: "Test", responses: answers }],
      amountOwedCents: 0, pricingSnapshot: {}, lateRateLabel: null,
    });
    mocks.getClubEventRecords.mockResolvedValue({
      clubs: [club],
      registrations: [{ publicSubmission: { definition }, attendees: [{ id: "a1", responses: answers }] }],
    });
    const result = await runClubReport({
      eventId: "e1", mode: "csv", columns: ["name", "hasDietaryNeed", "dietaryNeeds"],
      viewer: { kind: "staff", canViewDietaryDetails: true },
      actor: { kind: "staff", userId: "u1" },
    });
    expect("csv" in result && result.csv).toContain(expected);
    expect("csv" in result && result.csv).toContain("Yes");
  });
});

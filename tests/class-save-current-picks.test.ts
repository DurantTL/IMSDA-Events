import { beforeEach, describe, expect, it, vi } from "vitest";

/** A class save says what each person's picks were when the page read them. Synthetic data only. */
const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), writeAuditLog: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { setClassSelections } from "@/modules/honors/enrollment-repository";
import { classLockQuery } from "./support/class-lock-double";

const now = new Date("2026-10-15T15:00:00.000Z");
const event = {
  id: "event-1", isPublished: true, endsAt: new Date("2026-12-06T20:00:00.000Z"), timezone: "America/Chicago",
  registrationOpensOn: "2026-10-01", registrationClosesOn: "2026-11-30", waitlistEnabled: false,
};
const offering = (id: string, sessionId: string) => ({
  id, span: "SINGLE_SESSION", sessionId, locationId: null, site: null, capacity: 10, minimumAge: null, minimumClassLevel: null,
  prerequisites: [], perClubLimit: null, teacherName: "", location: "", isActive: true,
  honors: [{ honor: { id: `honor-${id}`, name: id, code: id, isActive: true } }],
  session: { name: sessionId, sortOrder: 0, locationId: null, location: null },
});

let db: ReturnType<typeof database>;
function database(held: string[]) {
  const value = {
    clubEventRegistration: {
      findUnique: vi.fn().mockResolvedValue({
        event,
        registration: {
          id: "registration-1", status: "SUBMITTED", locationId: null, location: null,
          attendees: [{ id: "attendee-1", profileSnapshot: { firstName: "Alex", lastName: "Sample", ageOnEventDate: 12, temporaryAttendeeType: "YOUTH" } }],
        },
      }),
    },
    clubRosterMember: { findMany: vi.fn().mockResolvedValue([]) },
    eventLocation: { count: vi.fn().mockResolvedValue(0) },
    honorOffering: { findMany: vi.fn().mockResolvedValue([offering("knots", "s1"), offering("birds", "s2")]) },
    honorOfferingPrerequisite: { findMany: vi.fn().mockResolvedValue([]) },
    honorClassWaitlistEntry: { groupBy: vi.fn().mockResolvedValue([]), findMany: vi.fn().mockResolvedValue([]) },
    honorSession: { findMany: vi.fn().mockResolvedValue([]) },
    honorClassChange: { createManyAndReturn: vi.fn(async () => []) },
    honorEnrollment: {
      groupBy: vi.fn().mockResolvedValue([]),
      findMany: vi.fn().mockResolvedValue(held.map((offeringId) => ({
        id: `e-${offeringId}`, registrationAttendeeId: "attendee-1", offeringId, adminPlacementReason: null, eventId: "event-1",
        registrationAttendee: { profileSnapshot: { firstName: "Alex", lastName: "Sample", ageOnEventDate: 12 } }, organization: { name: "Synthetic Pathfinders" },
      }))),
      deleteMany: vi.fn(),
      createManyAndReturn: vi.fn(async ({ data }: { data: unknown[] }) => data.map((_row, index) => ({ id: `e-new-${index}` }))),
    },
    $queryRaw: classLockQuery((): unknown => value.honorOffering.findMany),
    $executeRaw: vi.fn().mockResolvedValue(0),
    $transaction: vi.fn(async (work: (client: unknown) => unknown) => work(value)),
  };
  mocks.getPrisma.mockReturnValue(value);
  return value;
}

const save = (wanted: string[], startedFrom?: Record<string, string[]>) =>
  setClassSelections("club-1", "event-1", { accountId: "director-1" }, { "attendee-1": wanted }, now, {}, startedFrom);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.writeAuditLog.mockResolvedValue({});
  db = database(["knots"]);
});

describe("saving classes from a page", () => {
  it("saves when the person's picks are as the page read them", async () => {
    await save([], { "attendee-1": ["knots"] });
    expect(db.honorEnrollment.deleteMany).toHaveBeenCalled();
  });

  it("refuses, and removes nothing, when the picks have changed since", async () => {
    await expect(save(["birds"], { "attendee-1": [] })).rejects.toMatchObject({ code: "SELECTIONS_CHANGED", message: expect.stringContaining("changed since you opened") });
    expect(db.honorEnrollment.deleteMany).not.toHaveBeenCalled();
    expect(db.honorEnrollment.createManyAndReturn).not.toHaveBeenCalled();
  });

  it("succeeds when the saved picks are already what is asked, as on a repeat of a save", async () => {
    await save(["knots"], { "attendee-1": [] });
    expect(db.honorEnrollment.deleteMany).not.toHaveBeenCalled();
  });

  it("asks a page that says nothing about the start to reload before anything is removed", async () => {
    await expect(save(["birds"], {})).rejects.toMatchObject({ code: "SELECTIONS_CHANGED", message: expect.stringContaining("Reload") });
    expect(db.honorEnrollment.deleteMany).not.toHaveBeenCalled();
    await save(["knots", "birds"], {});
    expect(db.honorEnrollment.createManyAndReturn).toHaveBeenCalled();
  });

  it("compares only the classes the registration can see", async () => {
    await save(["birds"], { "attendee-1": ["knots", "elsewhere"] });
    expect(db.honorEnrollment.deleteMany).toHaveBeenCalled();
  });

  it("leaves the server's own saves as they are", async () => {
    await save(["birds"]);
    expect(db.honorEnrollment.deleteMany).toHaveBeenCalled();
  });
});

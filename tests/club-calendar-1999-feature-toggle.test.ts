import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Switching the club calendar off and on must not let family reminders reach back (#1999). A stand-in database; synthetic.
 */
const mocks = vi.hoisted(() => ({
  tx: {
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { createMany: vi.fn(), deleteMany: vi.fn() },
    clubCalendarReminderSetting: { updateMany: vi.fn() },
  },
  writeAuditLog: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ $transaction: async (run: (tx: unknown) => unknown) => run(mocks.tx) }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { setClubFeature } from "@/modules/club-features/repository";

const actor = { accountId: "account-1" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-03-01T15:00:00.000Z"));
  mocks.tx.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.tx.clubOptionalFeature.createMany.mockResolvedValue({ count: 1 });
  mocks.tx.clubOptionalFeature.deleteMany.mockResolvedValue({ count: 1 });
});

describe("the club calendar switch and family reminders", () => {
  it("clears when families went live on switching the calendar off", async () => {
    await setClubFeature("club-1", "club-calendar", false, actor);
    expect(mocks.tx.clubCalendarReminderSetting.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.tx.clubCalendarReminderSetting.updateMany).toHaveBeenCalledWith({ where: { organizationId: "club-1" }, data: { familiesActiveSince: null, familiesPreviousDays: null, familiesDaysChangedAt: null } });
  });

  it("starts the moment again, only for a club with reminders and families both on, when the calendar comes back", async () => {
    await setClubFeature("club-1", "club-calendar", true, actor);
    const calls = mocks.tx.clubCalendarReminderSetting.updateMany.mock.calls.map(([call]) => call);
    expect(calls[0].data).toEqual({ familiesActiveSince: null, familiesPreviousDays: null, familiesDaysChangedAt: null });
    expect(calls[1]).toEqual({ where: { organizationId: "club-1", enabled: true, includeFamilies: true }, data: { familiesActiveSince: new Date("2027-03-01T15:00:00.000Z") } });
  });

  it("touches nothing when the switch did not change, or for another feature", async () => {
    mocks.tx.clubOptionalFeature.createMany.mockResolvedValue({ count: 0 });
    await setClubFeature("club-1", "club-calendar", true, actor);
    await setClubFeature("club-1", "club-messages", true, actor);
    mocks.tx.clubOptionalFeature.createMany.mockResolvedValue({ count: 1 });
    await setClubFeature("club-1", "club-messages", true, actor);
    expect(mocks.tx.clubCalendarReminderSetting.updateMany).not.toHaveBeenCalled();
  });
});

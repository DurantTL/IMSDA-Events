import { beforeEach, describe, expect, it, vi } from "vitest";

/** Who is emailed about a request for their team, how often, and what the email holds. Synthetic data only. */
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ youth: vi.fn(), clubs: vi.fn(), find: vi.fn(), create: vi.fn(), process: vi.fn() }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({
  youthAdministratorGrant: { findMany: mocks.youth },
  clubsAdministratorGrant: { findMany: mocks.clubs },
  messageOutbox: { findUnique: mocks.find, create: mocks.create },
}) }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => true,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "help@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.process }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "IMAdventist" }) }));

import { notifySupportTeam } from "@/modules/support/support-team-email";

const input = { team: "YOUTH" as const, reportId: "pr-1", reference: "P-1", now: new Date("2026-12-26T15:20:00Z") };
const holder = (userId: string) => ({ userId, user: { email: `${userId}@example.test` } });
const keys = () => mocks.create.mock.calls.map((call) => call[0].data.idempotencyKey);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.youth.mockResolvedValue([holder("yd")]);
  mocks.clubs.mockResolvedValue([holder("ca")]);
  mocks.find.mockResolvedValue(null);
  mocks.create.mockResolvedValue({ id: "m-1" });
});

describe("notifySupportTeam", () => {
  it("emails nobody for website requests", async () => {
    await notifySupportTeam({ ...input, team: "SYSTEM" });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("emails only active holders of that role, with no words from the sender", async () => {
    await notifySupportTeam(input);
    expect(mocks.youth.mock.calls[0][0].where).toEqual({ revokedAt: null, user: { accountStatus: "ACTIVE" } });
    expect(mocks.clubs).not.toHaveBeenCalled();
    const data = mocks.create.mock.calls[0][0].data;
    expect(data.recipientEmail).toBe("yd@example.test");
    expect(data.bodyTextSnapshot).toContain("P-1");
    expect(data.bodyTextSnapshot).toContain("https://events.imsda.test/admin/problem-reports");
  });

  it("holds the public form to one an hour, and always tells them about one passed on", async () => {
    await notifySupportTeam(input);
    await notifySupportTeam({ ...input, passed: true });
    expect(keys()).toEqual(["support-assigned:YOUTH:yd:2026-12-26T15", "support-assigned:pr-1:YOUTH:yd:2026-12-26T15"]);
    mocks.create.mockClear();
    mocks.find.mockResolvedValue({ id: "m-1" });
    await notifySupportTeam(input);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("still emails the others when one fails", async () => {
    mocks.youth.mockResolvedValue([holder("a"), holder("b")]);
    mocks.create.mockRejectedValueOnce(new Error("duplicate")).mockResolvedValue({ id: "m-2" });
    await notifySupportTeam(input);
    expect(mocks.process.mock.calls[0][0].messageIds).toEqual(["m-2"]);
  });
});

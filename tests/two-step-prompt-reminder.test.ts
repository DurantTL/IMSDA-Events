import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  createManyAndReturn: vi.fn(),
  earlier: vi.fn(),
  twoStepOn: vi.fn(),
  configured: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    clubDirectorGrant: { findMany: mocks.findMany },
    messageOutbox: { createManyAndReturn: mocks.createManyAndReturn, findMany: mocks.earlier },
  }),
}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/modules/attendee-accounts/two-step-status", () => ({ accountIdsWithTwoStepOn: mocks.twoStepOn }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: mocks.configured,
  getAccountEmailSender: () => ({ name: "Events", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/invite-contacts", () => ({ loadInviteContacts: async () => ({ youthEmail: null, helpEmail: "help@example.test" }) }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "IMAdventist" }) }));

import { skipTwoStepPathFor } from "@/modules/attendee-accounts/return-destination";
import { sendTwoStepReminders } from "@/modules/system-admin/two-step-reminders";

const grant = (id: string, club: string) => ({ attendeeAccount: { id, displayName: `Sam ${id}`, email: `${id}@example.test` }, organization: { name: club } });
const now = new Date("2027-01-05T18:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.configured.mockReturnValue(true);
  mocks.findMany.mockResolvedValue([grant("a", "Alpha"), grant("a", "Beta"), grant("b", "Alpha"), grant("c", "Alpha")]);
  mocks.twoStepOn.mockResolvedValue(new Set(["c"]));
  mocks.createManyAndReturn.mockResolvedValue([{ id: "m1" }]);
  mocks.earlier.mockResolvedValue([]);
});

describe("two-step reminders", () => {
  it("queues one email per person without two-step, at most one a day", async () => {
    const result = await sendTwoStepReminders({ clubId: null, role: null }, "staff-1", now);

    const { data, skipDuplicates } = mocks.createManyAndReturn.mock.calls[0]![0];
    expect(skipDuplicates).toBe(true);
    expect(data.map((row: { idempotencyKey: string }) => row.idempotencyKey.replace(/:[^:]*$/, ""))).toEqual(["club-two-step-reminder:a", "club-two-step-reminder:b"]);
    expect(data[0].bodyTextSnapshot).toContain("https://events.example.test/account/clubs");
    expect(data[0].bodyTextSnapshot).toContain("help@example.test");
    expect(data[0].bodyTextSnapshot).toContain("Send a new code");
    expect(data[0].subjectSnapshot).toBe("Finish two-step sign-in to open your clubs");
    expect(data[1].subjectSnapshot).toBe("Finish two-step sign-in to open Alpha");
    expect(result).toEqual({ sent: 1, alreadyReminded: 1, messageIds: ["m1"] });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
  });

  it("lets a failed reminder be sent again the same day, under a new key", async () => {
    await sendTwoStepReminders({ clubId: null, role: null }, "staff-1", now);
    const first = mocks.createManyAndReturn.mock.calls[0]![0].data[0].idempotencyKey as string;

    mocks.earlier.mockResolvedValue([{ idempotencyKey: first, status: "FAILED" }]);
    await sendTwoStepReminders({ clubId: null, role: null }, "staff-1", now);
    expect(mocks.createManyAndReturn.mock.calls[1]![0].data[0].idempotencyKey).toBe(`${first}:2`);

    mocks.earlier.mockResolvedValue([{ idempotencyKey: first, status: "SENT" }]);
    await sendTwoStepReminders({ clubId: null, role: null }, "staff-1", now);
    expect(mocks.createManyAndReturn.mock.calls[2]![0].data[0].idempotencyKey).toBe(first);
  });

  it("asks only for active accounts, and for the one person when named", async () => {
    await sendTwoStepReminders({ clubId: null, role: null, accountId: "a" }, "staff-1", now);
    expect(mocks.findMany.mock.calls[0]![0].where).toMatchObject({ attendeeAccount: { status: "ACTIVE", disabledAt: null }, attendeeAccountId: "a", revokedAt: null });
  });

  it("sends nothing when email is off or everyone is set up", async () => {
    mocks.configured.mockReturnValue(false);
    await expect(sendTwoStepReminders({ clubId: null, role: null }, "staff-1", now)).rejects.toMatchObject({ code: "EMAIL_NOT_CONFIGURED" });
    mocks.configured.mockReturnValue(true);
    mocks.twoStepOn.mockResolvedValue(new Set(["a", "b", "c"]));
    await expect(sendTwoStepReminders({ clubId: null, role: null }, "staff-1", now)).rejects.toMatchObject({ code: "NOBODY_TO_REMIND" });
    expect(mocks.createManyAndReturn).not.toHaveBeenCalled();
  });
});

describe("where Not now goes", () => {
  it("returns to a page that opens without two-step, else registrations", () => {
    expect(skipTwoStepPathFor("/account")).toBe("/account");
    expect(skipTwoStepPathFor("/forms/camp-survey")).toBe("/forms/camp-survey");
    for (const closed of ["/account/clubs", "/account/clubs/x/roster", "/account/area-clubs/overview", "/account/club-registration/honors", "/account/instructor", "/account/leader-directory", "/account/waitlists", "/account/visiting-club/x", "", "https://evil.example/"]) {
      expect(skipTwoStepPathFor(closed)).toBe("/account/registrations");
    }
  });
});

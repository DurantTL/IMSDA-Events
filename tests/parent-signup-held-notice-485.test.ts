import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isNotificationEnabled: vi.fn(),
  getPrisma: vi.fn(),
  getAccountEmailSender: vi.fn(),
  isAccountEmailConfigured: vi.fn(),
  processAccountEmailQueue: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/notifications/settings", () => ({ isNotificationEnabled: mocks.isNotificationEnabled }));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda-events.test" }) }));
vi.mock("@/lib/logger", async () => {
  const actual = await vi.importActual<typeof import("@/lib/logger")>("@/lib/logger");
  return { ...actual, logError: mocks.logError };
});
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: vi.fn(async () => ({ productName: "IMAdventist", defaultSenderName: "IMAdventist" })) }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.processAccountEmailQueue }));
vi.mock("@/modules/communications/account-email", async () => {
  const actual = await vi.importActual<typeof import("@/modules/communications/account-email")>("@/modules/communications/account-email");
  return { ...actual, getAccountEmailSender: mocks.getAccountEmailSender, isAccountEmailConfigured: mocks.isAccountEmailConfigured };
});

import { AccountEmailNotConfiguredError } from "@/modules/communications/account-email";
import { sendDueHeldSignupNotices } from "@/modules/parent-signups/held-notice";

const ENDED = { id: "ended", name: "Synthetic Camporee", timezone: "America/Chicago", endsAt: new Date("2026-10-04T22:00:00Z") };
const AHEAD = { ...ENDED, id: "ahead", endsAt: new Date("2027-05-01T22:00:00Z") };
const NOW = new Date("2026-10-10T15:00:00Z");

function database(groups: Array<{ eventId: string; status: string; count: number }>, options: { told?: boolean; admins?: number } = {}) {
  const createManyAndReturn = vi.fn(async ({ data }: { data: unknown[] }) => data.map((_, index) => ({ id: `message-${index}` })));
  const feed = vi.fn().mockResolvedValue({ count: 1 });
  const db = {
    clubParentSubmission: { groupBy: vi.fn().mockResolvedValue(groups.map((group) => ({ eventId: group.eventId, status: group.status, _count: { _all: group.count } }))) },
    event: { findMany: vi.fn().mockResolvedValue([ENDED, AHEAD].filter((event) => groups.some((group) => group.eventId === event.id))) },
    messageOutbox: { findMany: vi.fn().mockResolvedValue(options.told ? [{ idempotencyKey: "parent-signup-held:ended:admin-0" }] : []) },
    user: { findMany: vi.fn().mockResolvedValue(Array.from({ length: options.admins ?? 2 }, (_, index) => ({ id: `admin-${index}`, email: `admin${index}@imsda-events.test`, displayName: "Admin" }))) },
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run({ messageOutbox: { createManyAndReturn }, adminAlertFeedItem: { createMany: feed } })),
  };
  mocks.getPrisma.mockReturnValue(db);
  return { db, createManyAndReturn, feed };
}

const held = [
  { eventId: "ended", status: "DECLINED", count: 2 },
  { eventId: "ended", status: "PENDING", count: 3 },
  { eventId: "ahead", status: "PENDING", count: 1 },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isNotificationEnabled.mockResolvedValue(true);
  mocks.getAccountEmailSender.mockReturnValue({ name: "IMAdventist", address: "no-reply@imsda-events.test", replyTo: null });
  mocks.isAccountEmailConfigured.mockReturnValue(true);
});

describe("held parent sign-up notice (#485)", () => {
  it("tells every system administrator once for an ended event, with the event's name, two counts and a link", async () => {
    const { createManyAndReturn, feed } = database(held);
    expect(await sendDueHeldSignupNotices(NOW)).toEqual({ events: 1, queued: 2, failed: 0 });
    expect(createManyAndReturn).toHaveBeenCalledTimes(1);
    const [{ data, skipDuplicates }] = createManyAndReturn.mock.calls[0] as unknown as [{ data: Array<Record<string, string>>; skipDuplicates: boolean }];
    expect(skipDuplicates).toBe(true);
    expect(data.map((row) => row.idempotencyKey)).toEqual(["parent-signup-held:ended:admin-0", "parent-signup-held:ended:admin-1"]);
    expect(data[0].subjectSnapshot).toBe("Parent sign-ups held after Synthetic Camporee");
    expect(data[0].bodyTextSnapshot).toContain("Cancelled (declined by a director or the conference): 2\nPending approval: 3");
    expect(data[0].bodyTextSnapshot).toContain("https://events.imsda-events.test/more/club-assignments?event=ended#parent-signups-heading");
    expect(feed).toHaveBeenCalledTimes(1);
    expect(mocks.processAccountEmailQueue).toHaveBeenCalledWith({ messageIds: ["message-0", "message-1"] });
  });

  it("reads the earlier notices once for all ended events, and one event that fails does not stop the others", async () => {
    const other = { ...ENDED, id: "second" };
    const { db, createManyAndReturn } = database([...held, { eventId: "second", status: "PENDING", count: 1 }]);
    db.event.findMany.mockResolvedValue([ENDED, other]);
    createManyAndReturn.mockRejectedValueOnce(new Error("synthetic"));
    expect(await sendDueHeldSignupNotices(NOW)).toEqual({ events: 1, queued: 2, failed: 1 });
    expect(db.messageOutbox.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.logError).toHaveBeenCalledTimes(1);
  });

  it("asks only for declined and waiting sign-ups, and only active system administrators", async () => {
    const { db } = database(held);
    await sendDueHeldSignupNotices(NOW);
    expect(db.clubParentSubmission.groupBy.mock.calls[0][0].where).toEqual({ status: { in: ["DECLINED", "PENDING"] } });
    expect(db.user.findMany.mock.calls[0][0].where).toMatchObject({ globalRole: "SYSTEM_ADMIN", accountStatus: "ACTIVE" });
  });

  it.each([
    ["there are none", [], {}],
    ["the event has not ended", [{ eventId: "ahead", status: "DECLINED", count: 1 }], {}],
    ["the event was already told", held, { told: true }],
    ["there is no system administrator", held, { admins: 0 }],
  ])("does nothing when %s", async (_case, groups, options) => {
    const { createManyAndReturn } = database(groups, options);
    expect(await sendDueHeldSignupNotices(NOW)).toEqual({ events: 0, queued: 0, failed: 0 });
    expect(createManyAndReturn).not.toHaveBeenCalled();
  });

  it("waits while the switch is off or account email is not set up", async () => {
    mocks.isNotificationEnabled.mockResolvedValue(false);
    const off = database(held);
    await sendDueHeldSignupNotices(NOW);
    expect(off.createManyAndReturn).not.toHaveBeenCalled();

    mocks.isNotificationEnabled.mockResolvedValue(true);
    mocks.getAccountEmailSender.mockImplementation(() => { throw new AccountEmailNotConfiguredError("Account email is not configured."); });
    const unset = database(held);
    expect(await sendDueHeldSignupNotices(NOW)).toEqual({ events: 0, queued: 0, failed: 0 });
    expect(unset.createManyAndReturn).not.toHaveBeenCalled();
  });
});

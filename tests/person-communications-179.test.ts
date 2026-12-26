import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  auditCreate: vi.fn(),
  auditFindMany: vi.fn(),
  accountLinks: vi.fn(),
  staffLinks: vi.fn(),
  merges: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    messageOutbox: { findMany: mocks.findMany },
    auditLog: { create: mocks.auditCreate, findMany: mocks.auditFindMany },
    attendeeAccountPersonLink: { findMany: mocks.accountLinks },
    userPersonLink: { findMany: mocks.staffLinks },
    personMerge: { findMany: mocks.merges },
  }),
}));

import { loadPersonCommunications } from "@/modules/system-admin/person-communications";

const admin = { userId: "usr_admin", scope: "full" as const, globalRole: "SYSTEM_ADMIN" as const };
const target = { kind: "staff" as const, id: "usr_1", staffId: "usr_1", accountId: "acct_1" };

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "msg_1",
    eventId: "evt_1",
    event: { name: "Synthetic Camp Meeting" },
    templateKey: "PAYMENT_RECEIPT",
    recipientKind: "REGISTRANT",
    recipientEmail: "sam@example.test",
    subjectSnapshot: "Your receipt",
    status: "SENT",
    providerDeliveryStatus: null,
    attemptCount: 1,
    capturedAt: null,
    sentAt: new Date("2026-06-01T00:05:00.000Z"),
    deliveredAt: null,
    failedAt: null,
    createdAt: new Date("2026-06-01T00:05:00.000Z"),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-13T12:00:00.000Z"));
  mocks.auditCreate.mockResolvedValue({});
  mocks.auditFindMany.mockResolvedValue([]);
  mocks.accountLinks.mockResolvedValue([]);
  mocks.staffLinks.mockResolvedValue([]);
  mocks.merges.mockResolvedValue([]);
});

describe("person communication history (#179)", () => {
  it("gives a Clubs Administrator nothing: no read and no audit", async () => {
    expect(await loadPersonCommunications({ userId: "usr_9", scope: "clubs" }, target)).toBeNull();
    expect(await loadPersonCommunications({ userId: "usr_9", scope: null }, target)).toBeNull();
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("refuses a staff login that is not a system administrator even when the scope says full", async () => {
    expect(await loadPersonCommunications({ userId: "usr_9", scope: "full", globalRole: null }, target)).toBeNull();
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("reads the person's own account mail and mail on registrations held by their account, never the body", async () => {
    mocks.findMany.mockResolvedValue([]);
    await loadPersonCommunications(admin, target);
    const args = mocks.findMany.mock.calls[0]![0];
    expect(args.where.OR).toEqual([
      { accountUserId: { in: ["usr_1"] } },
      { accountAttendeeId: { in: ["acct_1"] } },
      { registration: { accountHolderPerson: { OR: [
        { attendeeAccountLinks: { some: { accountId: { in: ["acct_1"] } } } },
        { userLinks: { some: { userId: { in: ["usr_1"] } } } },
      ] } } },
    ]);
    expect(args.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(args.take).toBe(101);
    expect(args.select).not.toHaveProperty("bodyTextSnapshot");
    expect(args.select).not.toHaveProperty("bodyHtmlSnapshot");
  });

  it("writes exactly one audit row with ids and counts only", async () => {
    mocks.findMany.mockResolvedValue([
      row(),
      row({ id: "msg_2", eventId: "evt_2", event: { name: "Other Event" }, recipientEmail: "other@example.test", subjectSnapshot: "Secret subject" }),
      row({ id: "msg_3", eventId: null, event: null, templateKey: "ACCOUNT_ACTIVATION", recipientKind: "ACCOUNT" }),
    ]);
    const result = await loadPersonCommunications(admin, target);
    expect(result!.rows).toHaveLength(3);
    expect(result!.rows[2]).toMatchObject({ eventName: "No event", recipientRole: "Account email" });
    expect(mocks.auditCreate).toHaveBeenCalledTimes(1);
    const data = mocks.auditCreate.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      actorUserId: "usr_admin",
      action: "PERSON_CROSS_EVENT_READ",
      entityType: "PersonIdentityRead",
      entityId: "usr_1",
      metadata: { surface: "PERSON_COMMUNICATIONS", kind: "staff", staffId: "usr_1", accountId: "acct_1", eventIds: ["evt_1", "evt_2"], resultCount: 3, resultIds: ["msg_1", "msg_2", "msg_3"], moreExist: 0, truncated: false },
    });
    expect(JSON.stringify(data)).not.toMatch(/example\.test|Secret subject|receipt/i);
  });

  it("withholds a health message's subject and carries no body text", async () => {
    mocks.findMany.mockResolvedValue([row({ templateKey: "HEALTH_RECORD_LINK", subjectSnapshot: "Allergy form for Sam", bodyTextSnapshot: "peanut" })]);
    const result = await loadPersonCommunications(admin, target);
    expect(result!.rows[0]!.subject).toBe("Health record message");
    expect(JSON.stringify(result)).not.toMatch(/Allergy|peanut/);
    expect(result!.rows[0]).not.toHaveProperty("bodyText");
  });

  it("caps at 100 and says when more exist", async () => {
    mocks.findMany.mockResolvedValue(Array.from({ length: 101 }, (_, index) => row({ id: `msg_${index}` })));
    const result = await loadPersonCommunications(admin, { ...target, kind: "account", id: "acct_1" });
    expect(result).toMatchObject({ hasMore: true, limit: 100 });
    expect(result!.rows).toHaveLength(100);
    expect(mocks.auditCreate.mock.calls[0]![0].data).toMatchObject({ entityType: "PersonIdentityRead", metadata: { kind: "account", resultCount: 100, moreExist: 1 } });
  });

  it("does not return anything when the audit entry cannot be written", async () => {
    mocks.findMany.mockResolvedValue([row()]);
    mocks.auditCreate.mockRejectedValue(new Error("db down"));
    await expect(loadPersonCommunications(admin, target)).rejects.toThrow("db down");
  });

  it("includes mail of records merged into this person, and names them in the audit entry", async () => {
    // per_old was merged under per_main (the person this account is linked to).
    mocks.accountLinks.mockImplementation(async (args: { where: { accountId?: string } }) => (
      args.where.accountId ? [{ personId: "per_main" }] : [{ accountId: "acct_old" }]
    ));
    mocks.merges.mockImplementation(async (args: { where: { primaryPersonId?: { in: string[] } } }) => (
      args.where.primaryPersonId?.in.includes("per_main") ? [{ id: "merge_1", primaryPersonId: "per_main", secondaryPersonId: "per_old" }] : []
    ));
    mocks.findMany.mockResolvedValue([row()]);
    const result = await loadPersonCommunications(admin, target);
    const where = mocks.findMany.mock.calls[0]![0].where;
    expect(where.OR).toContainEqual({ accountAttendeeId: { in: ["acct_1", "acct_old"] } });
    expect(where.OR.at(-1).registration.accountHolderPerson.OR).toContainEqual({ id: { in: ["per_main", "per_old"] } });
    expect(mocks.merges.mock.calls.every((call) => call[0].where.state === "ACTIVE")).toBe(true);
    expect(result!.mergedRecordCount).toBe(1);
    expect(mocks.auditCreate.mock.calls[0]![0].data.metadata).toMatchObject({ mergedPersonIds: ["per_old"] });
  });

  it("looks up no merges and reads nothing for a viewer who may not open the history", async () => {
    await loadPersonCommunications({ userId: "usr_9", scope: "clubs" }, target);
    expect(mocks.accountLinks).not.toHaveBeenCalled();
    expect(mocks.merges).not.toHaveBeenCalled();
  });

  it("does not record the same list again when the page is reloaded, but records a changed one and every download", async () => {
    mocks.findMany.mockResolvedValue([row()]);
    await loadPersonCommunications(admin, target);
    const written = mocks.auditCreate.mock.calls[0]![0].data.metadata;
    mocks.auditFindMany.mockResolvedValue([{ metadata: written }]);
    mocks.auditCreate.mockClear();

    await loadPersonCommunications(admin, target);
    expect(mocks.auditCreate).not.toHaveBeenCalled();
    expect(mocks.auditFindMany.mock.calls.at(-1)![0].where).toMatchObject({
      actorUserId: "usr_admin",
      action: "PERSON_CROSS_EVENT_READ",
      entityId: "usr_1",
      createdAt: { gte: new Date("2026-11-13T11:45:00.000Z") },
    });

    await loadPersonCommunications(admin, target, { surface: "PERSON_COMMUNICATIONS_EXPORT" });
    expect(mocks.auditCreate).toHaveBeenCalledTimes(1);

    mocks.findMany.mockResolvedValue([row({ id: "msg_new" }), row()]);
    await loadPersonCommunications(admin, target);
    expect(mocks.auditCreate).toHaveBeenCalledTimes(2);
  });
});

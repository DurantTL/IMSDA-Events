import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  sessionFind: vi.fn(),
  youthFind: vi.fn(),
  youthFindFirst: vi.fn(),
  youthUpdateMany: vi.fn(),
  youthUpsert: vi.fn(),
  youthUpdate: vi.fn(),
  codeFind: vi.fn(),
  codeUpdateMany: vi.fn(),
  memberFind: vi.fn(),
  grants: vi.fn(),
  audit: vi.fn(),
  beginSignUp: vi.fn(),
  queueParent: vi.fn(),
  birth: vi.fn(),
  cookie: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({}) }));
vi.mock("@/lib/prisma", () => {
  const client = {
    platformSettings: { findUnique: mocks.settings },
    attendeeSession: { findUnique: mocks.sessionFind },
    youthAccount: { findUnique: mocks.youthFind, findFirst: mocks.youthFindFirst, updateMany: mocks.youthUpdateMany, upsert: mocks.youthUpsert, update: mocks.youthUpdate },
    youthAccountCode: { findUnique: mocks.codeFind, updateMany: mocks.codeUpdateMany },
    clubRosterMember: { findFirst: mocks.memberFind },
    clubDirectorGrant: { findMany: mocks.grants },
    $transaction: (run: (tx: unknown) => unknown) => run(client),
  };
  return { getPrisma: () => client };
});
vi.mock("@/modules/security/session-cookies", () => ({ attendeeSessionCookie: { read: mocks.cookie } }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: null }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrNull: mocks.birth }));
vi.mock("@/modules/attendee-accounts/account-service", () => ({
  beginAttendeeSignUp: mocks.beginSignUp,
  normalizeAttendeeEmail: (value: string) => value.trim().toLowerCase(),
}));
vi.mock("@/modules/youth-accounts/email", () => ({ queueYouthParentEmail: mocks.queueParent }));

import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import { normalizeYouthCode, youthAgeProblem } from "@/modules/youth-accounts/domain";
import { decideAsParent, resendParentEmail, resolveParentLink } from "@/modules/youth-accounts/parent";
import { beginYouthSignUp } from "@/modules/youth-accounts/signup";

const NOW = new Date("2027-03-01T18:00:00Z");
const MINOR = "2012-05-17";
const ADULT = "2005-05-17";
const approved = new Date("2027-02-01T00:00:00Z");

function youthRow(overrides: Record<string, unknown> = {}) {
  return { sealedBirthDate: "sealed", approvedAt: null, declinedAt: null, switchedOffAt: null, ...overrides };
}

function session(youthAccount: unknown) {
  return {
    id: "session-1",
    expiresAt: new Date("2027-04-01T00:00:00Z"),
    revokedAt: null,
    lastSeenAt: NOW,
    account: { id: "acct-1", email: "teen@example.test", displayName: "Sample Teen", status: "ACTIVE", emailVerifiedAt: NOW, disabledAt: null, youthAccount },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.resetAllMocks();
  mocks.settings.mockResolvedValue({ youthAccountsEnabled: true });
  mocks.birth.mockReturnValue(MINOR);
  mocks.cookie.mockReturnValue("token");
});

describe("youth account age and code rules", () => {
  it("allows 13 to 17 only", () => {
    expect(youthAgeProblem(null, NOW)).toBe("NO_BIRTH_DATE");
    expect(youthAgeProblem("2014-03-02", NOW)).toBe("UNDER_13");
    expect(youthAgeProblem("2014-03-01", NOW)).toBeNull();
    expect(youthAgeProblem("2009-03-02", NOW)).toBeNull();
    expect(youthAgeProblem("2009-03-01", NOW)).toBe("ADULT");
  });

  it("ignores case, spaces and dashes in a typed code", () => {
    expect(normalizeYouthCode(" abcd-efgh 2345 ")).toBe("ABCDEFGH2345");
  });
});

describe("who a youth session resolves to", () => {
  it.each([
    ["waiting for a parent", youthRow()],
    ["declined", youthRow({ declinedAt: approved })],
    ["switched off", youthRow({ approvedAt: approved, switchedOffAt: approved })],
  ])("is nobody while %s", async (_label, row) => {
    mocks.sessionFind.mockResolvedValue(session(row));
    await expect(getCurrentAttendee()).resolves.toEqual({ account: null, via: null, sessionId: null, youthHeld: true });
  });

  it("is nobody when the feature is off, even if approved", async () => {
    mocks.settings.mockResolvedValue({ youthAccountsEnabled: false });
    mocks.sessionFind.mockResolvedValue(session(youthRow({ approvedAt: approved })));
    expect((await getCurrentAttendee()).account).toBeNull();
  });

  it("is the account, marked as a minor's, once approved", async () => {
    mocks.sessionFind.mockResolvedValue(session(youthRow({ approvedAt: approved })));
    expect((await getCurrentAttendee()).account).toMatchObject({ id: "acct-1", minorYouth: true });
  });

  it("is an ordinary account from 18, whatever was decided", async () => {
    mocks.birth.mockReturnValue(ADULT);
    mocks.sessionFind.mockResolvedValue(session(youthRow({ switchedOffAt: approved })));
    const { account } = await getCurrentAttendee();
    expect(account?.id).toBe("acct-1");
    expect(account).not.toHaveProperty("minorYouth");
  });

  it("holds the account when the birth date can't be read", async () => {
    mocks.birth.mockReturnValue(null);
    mocks.sessionFind.mockResolvedValue(session(youthRow()));
    expect((await getCurrentAttendee()).account).toBeNull();
  });

  it("gives a minor no club role", async () => {
    const organization = { id: "club-1", name: "Sample Club", clubKind: "PATHFINDER", guestEventId: null, parentOrganization: null };
    mocks.grants.mockResolvedValue([{ role: "DIRECTOR", attendeeAccount: { youthAccount: { sealedBirthDate: "sealed" } }, organization }]);
    await expect(listDirectedClubs("acct-1", NOW)).resolves.toEqual([]);
  });
});

describe("youth sign-up", () => {
  const input = { email: "teen@example.test", displayName: "Sample Teen", password: "synthetic-password-1", code: "ABCD-EFGH-2345", parentEmail: "parent@example.test" };

  function usableCode(overrides: Record<string, unknown> = {}) {
    mocks.codeFind.mockResolvedValue({ id: "code-1", organizationId: "club-1", rosterMemberId: "member-1", expiresAt: new Date("2027-03-05T00:00:00Z"), usedAt: null, revokedAt: null, ...overrides });
    mocks.memberFind.mockResolvedValue({ personId: "person-1", sealedBirthDate: "sealed", person: { firstName: "Sample", lastName: "Teen" }, organization: { name: "Sample Club", isActive: true } });
    mocks.youthFindFirst.mockResolvedValue(null);
    mocks.codeUpdateMany.mockResolvedValue({ count: 1 });
    mocks.youthUpsert.mockResolvedValue({ id: "youth-1" });
    mocks.beginSignUp.mockResolvedValue({ outcome: "created", accountId: "acct-1", pendingToken: "p", expiresAt: NOW });
  }

  it("refuses a parent address that is the youth's own, before spending anything", async () => {
    usableCode();
    await expect(beginYouthSignUp({ ...input, parentEmail: "Teen@example.test" })).rejects.toMatchObject({ code: "PARENT_EMAIL_SAME" });
    expect(mocks.codeUpdateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["used", { usedAt: NOW }],
    ["cancelled", { revokedAt: NOW }],
    ["expired", { expiresAt: new Date("2027-02-01T00:00:00Z") }],
  ])("gives the one neutral answer for a %s code", async (_label, overrides) => {
    usableCode(overrides);
    await expect(beginYouthSignUp(input)).rejects.toMatchObject({ code: "CODE_INVALID" });
    expect(mocks.beginSignUp).not.toHaveBeenCalled();
  });

  it("refuses once the roster member is 18", async () => {
    usableCode();
    mocks.birth.mockReturnValue(ADULT);
    await expect(beginYouthSignUp(input)).rejects.toMatchObject({ code: "CODE_INVALID" });
  });

  it("leaves an address that already has an account untouched, spending the code", async () => {
    usableCode();
    mocks.beginSignUp.mockResolvedValue({ outcome: "existing", accountId: "other", pendingToken: "p", expiresAt: NOW });
    await expect(beginYouthSignUp(input)).resolves.toMatchObject({ parentMessageId: null });
    expect(mocks.codeUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.youthUpsert).not.toHaveBeenCalled();
  });

  it("holds the new account and asks the parent, with ids only in the audit", async () => {
    usableCode();
    mocks.queueParent.mockResolvedValue("message-1");
    await expect(beginYouthSignUp(input)).resolves.toMatchObject({ parentMessageId: "message-1" });
    expect(mocks.youthUpsert.mock.calls[0][0].create).toMatchObject({ accountId: "acct-1", approvedAt: null });
    expect(JSON.stringify(mocks.audit.mock.calls[0][0])).not.toMatch(/example\.test|Sample|2012/);
  });
});

describe("the parent's link", () => {
  function link(overrides: Record<string, unknown> = {}) {
    mocks.youthFind.mockResolvedValue({
      id: "youth-1", organizationId: "club-1", ...youthRow(), linkExpiresAt: new Date("2027-03-10T00:00:00Z"),
      person: { firstName: "Sample", lastName: "Teen" }, organization: { name: "Sample Club" }, account: { displayName: "Sample Teen" }, ...overrides,
    });
    mocks.youthUpdateMany.mockResolvedValue({ count: 1 });
  }

  it("only reads when the link is opened", async () => {
    link();
    await expect(resolveParentLink("t")).resolves.toMatchObject({ clubName: "Sample Club", state: "WAITING" });
    expect(mocks.youthUpdateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["expired", { linkExpiresAt: new Date("2027-02-01T00:00:00Z") }],
    ["declined", { declinedAt: approved }],
    ["switched off", { approvedAt: approved, switchedOffAt: approved }],
  ])("gives the neutral answer once %s", async (_label, overrides) => {
    link(overrides);
    await expect(decideAsParent("t", "approve")).rejects.toMatchObject({ code: "LINK_INVALID" });
    expect(mocks.youthUpdateMany).not.toHaveBeenCalled();
  });

  it("does nothing for an 18-year-old or with the feature off", async () => {
    link({ approvedAt: approved });
    mocks.birth.mockReturnValue(ADULT);
    await expect(decideAsParent("t", "switch-off")).rejects.toMatchObject({ code: "LINK_INVALID" });
    mocks.birth.mockReturnValue(MINOR);
    mocks.settings.mockResolvedValue({ youthAccountsEnabled: false });
    await expect(resolveParentLink("t")).rejects.toMatchObject({ code: "LINK_INVALID" });
  });

  it("approves once, then only switches off", async () => {
    link();
    await decideAsParent("t", "approve");
    expect(mocks.youthUpdateMany.mock.calls[0][0]).toMatchObject({ where: { approvedAt: null }, data: { approvedAt: NOW } });
    link({ approvedAt: approved });
    await expect(decideAsParent("t", "approve")).rejects.toMatchObject({ code: "LINK_INVALID" });
    await decideAsParent("t", "switch-off");
    // The first approval is kept apart, and a switch-off leaves it alone.
    expect(mocks.youthUpdateMany.mock.calls[1][0]).toEqual({ where: { id: "youth-1", firstApprovedAt: null }, data: { firstApprovedAt: NOW } });
    expect(mocks.youthUpdateMany.mock.calls[2][0].data).toEqual({ switchedOffAt: NOW });
    // A parent's switch-off counts as a lasting no.
    expect(mocks.youthUpdateMany.mock.calls[3][0]).toEqual({ where: { id: "youth-1", firstDeclinedAt: null }, data: { firstDeclinedAt: NOW } });
  });
});

describe("declining and asking a parent again", () => {
  it("keeps a record of the first decline that asking again does not clear", async () => {
    waiting();
    await decideAsParent("t", "decline");
    expect(mocks.youthUpdateMany.mock.calls[1][0]).toEqual({ where: { id: "youth-1", firstDeclinedAt: null }, data: { firstDeclinedAt: NOW } });
  });

  function waiting(overrides: Record<string, unknown> = {}) {
    mocks.youthFind.mockResolvedValue({
      id: "youth-1", organizationId: "club-1", ...youthRow(), linkExpiresAt: new Date("2027-03-10T00:00:00Z"), parentEmail: "parent@example.test",
      person: { firstName: "Sample", lastName: "Teen" }, organization: { name: "Sample Club" },
      account: { id: "acct-1", email: "teen@example.test", displayName: "Sample Teen" }, ...overrides,
    });
    mocks.youthUpdateMany.mockResolvedValue({ count: 1 });
    mocks.queueParent.mockResolvedValue("message-2");
  }

  it("records a decline once and audits it without names or addresses", async () => {
    waiting();
    await decideAsParent("t", "decline");
    expect(mocks.youthUpdateMany.mock.calls[0][0]).toMatchObject({ where: { approvedAt: null, declinedAt: null }, data: { declinedAt: NOW } });
    expect(mocks.audit.mock.calls[0][0]).toMatchObject({ action: "YOUTH_ACCOUNT_DECLINED" });
    expect(JSON.stringify(mocks.audit.mock.calls[0][0])).not.toMatch(/example\.test|Sample Teen/);
  });

  it("refuses when another press got there first", async () => {
    waiting();
    mocks.youthUpdateMany.mockResolvedValue({ count: 0 });
    await expect(decideAsParent("t", "decline")).rejects.toMatchObject({ code: "LINK_INVALID" });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("resends to the same address", async () => {
    waiting();
    await expect(resendParentEmail("youth-1", undefined)).resolves.toBe("message-2");
    expect(mocks.youthUpdateMany.mock.calls[0][0]).toMatchObject({ data: { parentEmail: "parent@example.test" } });
    expect(mocks.queueParent.mock.calls[0][1]).toMatchObject({ youthAccountId: "youth-1", parentEmail: "parent@example.test" });
    expect(mocks.audit.mock.calls[0][0]).toMatchObject({ action: "YOUTH_ACCOUNT_PARENT_EMAIL_RESENT" });
  });

  it("resends to a corrected address", async () => {
    waiting();
    await resendParentEmail("youth-1", "Other@example.test");
    expect(mocks.youthUpdateMany).toHaveBeenCalledWith({
      where: { id: "youth-1", approvedAt: null, declinedAt: null, switchedOffAt: null },
      data: { parentEmail: "other@example.test" },
    });
    expect(mocks.queueParent.mock.calls[0][1]).toMatchObject({ parentEmail: "other@example.test" });
  });

  it.each([
    ["the youth's own address", {}, "Teen@example.test", "PARENT_EMAIL_SAME"],
    ["after a decline", { declinedAt: approved }, undefined, "NOT_POSSIBLE"],
    ["once approved", { approvedAt: approved }, undefined, "NOT_POSSIBLE"],
  ])("won't resend to %s", async (_label, overrides, address, code) => {
    waiting(overrides);
    await expect(resendParentEmail("youth-1", address)).rejects.toMatchObject({ code });
    expect(mocks.queueParent).not.toHaveBeenCalled();
  });
});

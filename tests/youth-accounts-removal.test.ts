import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

/** A small in-memory account and verification tokens, honoring the filters the real code uses. */
const state = vi.hoisted(() => ({
  account: { status: "PENDING_VERIFICATION" },
  tokens: [] as Array<Record<string, unknown>>,
  deleted: [] as string[],
  firstApprovedAt: null as Date | null,
  firstDeclinedAt: null as Date | null,
  declinedAt: null as Date | null,
  session: vi.fn(async () => ({ token: "session", expiresAt: new Date() })),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => {
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([key, value]) => value && typeof value === "object" && "gt" in value ? (row[key] as Date) > (value.gt as Date) : row[key] === value);
  const drop = (name: string) => ({ deleteMany: async () => { state.deleted.push(name); return { count: 1 }; } });
  const client = {
    platformSettings: { findUnique: async () => ({ youthAccountsEnabled: true }) },
    youthAccount: {
      findUnique: async () => ({
        id: "youth-1", accountId: "acct-1", personId: "person-1", sealedBirthDate: "sealed", parentEmail: "parent@example.test",
        approvedAt: null, firstApprovedAt: state.firstApprovedAt, firstDeclinedAt: state.firstDeclinedAt, declinedAt: state.declinedAt, switchedOffAt: null,
        person: null, account: { displayName: "Sample Teen", status: state.account.status },
      }),
      deleteMany: async () => ({ count: state.declinedAt || state.firstDeclinedAt || (state.firstApprovedAt && state.account.status === "ACTIVE") ? 0 : 1 }),
    },
    clubRosterMember: { findFirst: async () => ({ organization: { name: "Sample Club" } }) },
    attendeeAccountToken: {
      findUnique: async ({ where }: { where: Row }) => state.tokens.find((row) => matches(row, where)) ?? null,
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const found = state.tokens.filter((row) => matches(row, where));
        found.forEach((row) => Object.assign(row, data));
        return { count: found.length };
      },
    },
    attendeeAccount: { update: async ({ data }: { data: Row }) => Object.assign(state.account, data) },
    attendeeStepUpCode: { updateMany: async () => ({ count: 0 }) },
    attendeeCredential: drop("password"),
    attendeeSession: drop("sessions"),
    attendeeIdentity: drop("identities"),
    attendeePasskey: drop("passkeys"),
    attendeeMfaEnrollment: drop("two-step"),
    $transaction: (run: (tx: unknown) => unknown) => run(client),
  };
  return { getPrisma: () => client };
});
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrNull: () => "2012-05-17" }));
vi.mock("@/modules/attendee-accounts/session-store", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  createAttendeeSession: state.session,
}));

import { verifyAttendeeEmail } from "@/modules/attendee-accounts/account-service";
import { hashOneTimeCode } from "@/modules/attendee-accounts/codes";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { removeUnapprovedYouthAccount } from "@/modules/youth-accounts/director";

const NOW = new Date("2027-03-01T18:00:00Z");
const later = new Date("2027-03-02T18:00:00Z");
const remove = () => removeUnapprovedYouthAccount("club-1", { accountId: "director-1" }, "youth-1");
const verify = () => verifyAttendeeEmail({ pendingToken: "pending", code: "123456", userAgent: null });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  state.account = { status: "PENDING_VERIFICATION" };
  state.deleted = [];
  state.firstApprovedAt = null;
  state.firstDeclinedAt = null;
  state.declinedAt = null;
  state.tokens = [{
    id: "token-1", accountId: "acct-1", tokenHash: hashOpaqueToken("pending"), codeHash: hashOneTimeCode("123456"), sealedCode: "sealed",
    purpose: "EMAIL_VERIFICATION", expiresAt: later, codeExpiresAt: later, usedAt: null, attempts: 0,
  }];
});

describe("removing a youth sign-up", () => {
  it("leaves the emailed code working before removal", async () => {
    await expect(verify()).resolves.toMatchObject({ outcome: "verified" });
  });

  it("stops the old emailed code and clears every way in", async () => {
    await remove();
    await expect(verify()).resolves.toEqual({ outcome: "rejected" });
    expect(state.account).toMatchObject({ status: "PENDING_VERIFICATION", emailVerifiedAt: null });
    expect(state.tokens[0]).toMatchObject({ usedAt: NOW, codeHash: null, sealedCode: null });
    expect(state.deleted).toEqual(["password", "sessions", "identities", "passkeys", "two-step"]);
  });

  it.each([
    ["was approved and confirmed", () => { state.firstApprovedAt = NOW; state.account.status = "ACTIVE"; }],
    ["was declined", () => { state.declinedAt = NOW; }],
    ["was declined before the parent was asked again", () => { state.firstDeclinedAt = NOW; }],
  ])("is refused when the account %s", async (_label, arrange) => {
    arrange();
    await expect(remove()).rejects.toMatchObject({ code: "NOT_POSSIBLE" });
    expect(state.deleted).toEqual([]);
    expect(state.tokens[0].usedAt).toBeNull();
  });

  it("removes an approved sign-up whose email was never confirmed", async () => {
    state.firstApprovedAt = NOW;
    await remove();
    expect(state.deleted).toContain("password");
  });
});

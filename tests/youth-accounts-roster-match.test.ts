import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPrisma } from "@/lib/prisma";

const db = vi.hoisted(() => ({ settings: vi.fn(), members: vi.fn(), account: vi.fn(), accounts: vi.fn(), history: vi.fn(), youth: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    platformSettings: { findUnique: db.settings },
    clubRosterMember: { findMany: db.members },
    attendeeAccount: { findFirst: db.account, findMany: db.accounts },
    attendeeProfileChange: { findMany: db.history },
    youthAccount: { findUnique: db.youth },
  }),
}));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrNull: (value: string | null) => value }));

import { isRosterMatchedMinor, isYouthLimitedAccountId, listRosterMatchedAccounts, rosterMemberMatches } from "@/modules/youth-accounts/roster-match";

const NOW = new Date("2027-03-01T18:00:00Z");
const member = (overrides: Record<string, unknown> = {}) => ({
  clubYear: "2026-27",
  personId: "person-1",
  attendeeType: "YOUTH",
  sealedBirthDate: "2012-05-17",
  person: { firstName: "Sample", lastName: "Teen", attendeeAccountLinks: [] as { accountId: string }[] },
  contact: { email: "sample.teen@example.test" },
  parents: [{ email: "parent@example.test" }],
  guardians: [] as { email: string }[],
  organization: { name: "Sample Club" },
  ...overrides,
});
const teen = { id: "acct-1", email: "sample.teen@example.test", displayName: "Sample Teen" };

describe("matching an ordinary account to an under-18 roster member", () => {
  it("matches the child's own name and address", () => {
    expect(rosterMemberMatches(member(), teen, NOW)).toBe(true);
    expect(rosterMemberMatches(member(), { ...teen, displayName: "sample  TEEN" }, NOW)).toBe(true);
    expect(rosterMemberMatches(member({ sealedBirthDate: null }), teen, NOW)).toBe(true);
  });

  it("matches a linked person without a contact address", () => {
    const linked = member({ contact: null, person: { firstName: "Sample", lastName: "Teen", attendeeAccountLinks: [{ accountId: "acct-1" }] } });
    expect(rosterMemberMatches(linked, teen, NOW)).toBe(true);
  });

  it.each([
    ["a parent sharing only the address", member(), { ...teen, displayName: "Pat Teen" }],
    ["someone sharing only the name", member(), { ...teen, email: "other@example.test" }],
    ["an address the roster lists for a parent", member({ parents: [{ email: "Sample.Teen@example.test" }] }), teen],
    ["an adult member", member({ sealedBirthDate: "1990-01-01" }), teen],
  ])("leaves out %s", (_label, row, account) => {
    expect(rosterMemberMatches(row, account, NOW)).toBe(false);
  });
});

describe("applying the match", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.settings.mockResolvedValue({ youthAccountsEnabled: true });
    db.members.mockResolvedValue([member()]);
    db.account.mockResolvedValue(teen);
    db.history.mockResolvedValue([]);
    db.youth.mockResolvedValue(null);
  });

  it("applies while the switch is on", async () => {
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(true);
  });

  it("does nothing while the switch is off", async () => {
    db.settings.mockResolvedValue({ youthAccountsEnabled: false });
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(false);
    expect(db.members).not.toHaveBeenCalled();
  });

  it("still matches after the account is renamed", async () => {
    db.history.mockResolvedValue([{ accountId: "acct-1", field: "displayName", oldValue: "Sample Teen" }]);
    await expect(isRosterMatchedMinor({ ...teen, displayName: "Sam T" }, NOW)).resolves.toBe(true);
  });

  it("finds a tagged address through the query by last name", async () => {
    await expect(isRosterMatchedMinor({ ...teen, email: "sample.teen+x@example.test" }, NOW)).resolves.toBe(true);
    expect(JSON.stringify(db.members.mock.calls[0][0].where)).toContain('"lastName":{"in":["Sample Teen","Teen"]');
  });

  it("covers last year's roster and staff with a birth date under 18", async () => {
    db.members.mockResolvedValue([member({ attendeeType: "STAFF", sealedBirthDate: "2010-05-17" })]);
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(true);
    expect(db.members.mock.calls[0][0].where.clubYear.in).toHaveLength(2);
    db.members.mockResolvedValue([member({ attendeeType: "STAFF", sealedBirthDate: null })]);
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(false);
  });

  it("refuses a role for a matched account", async () => {
    await expect(isYouthLimitedAccountId(getPrisma(), "acct-1", NOW)).resolves.toBe(true);
    db.settings.mockResolvedValue({ youthAccountsEnabled: false });
    await expect(isYouthLimitedAccountId(getPrisma(), "acct-1", NOW)).resolves.toBe(false);
  });

  it("lets this year's row overrule last year's", async () => {
    db.members.mockResolvedValue([member({ sealedBirthDate: "1990-01-01" }), member({ clubYear: "2025-26", sealedBirthDate: null })]);
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(false);
    db.members.mockResolvedValue([member({ clubYear: "2025-26" })]);
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(true);
  });

  it("lists a tagged address on a profile never saved", async () => {
    const tagged = { ...teen, email: "sample.teen+x@example.test", firstName: null, lastName: null };
    db.accounts.mockImplementation(async ({ select }: { select: Record<string, boolean> }) => (select.displayName ? [tagged] : [{ id: tagged.id, email: tagged.email }]));
    await expect(listRosterMatchedAccounts(NOW)).resolves.toEqual([{ accountId: "acct-1", name: "Sample Teen", email: tagged.email, clubName: "Sample Club" }]);
  });

  it("leaves out an account with a role or a cleared match", async () => {
    db.account.mockResolvedValue(null);
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(false);
    expect(db.account.mock.calls[0][0].where).toMatchObject({
      youthMatchClearedAt: null, youthAccount: { is: null }, linkedUser: { is: null }, honorInstructorRoles: { none: { revokedAt: null } },
    });
  });
});

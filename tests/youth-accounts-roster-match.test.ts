import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ settings: vi.fn(), members: vi.fn(), account: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    platformSettings: { findUnique: db.settings },
    clubRosterMember: { findMany: db.members },
    attendeeAccount: { findFirst: db.account },
  }),
}));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrNull: (value: string | null) => value }));

import { isRosterMatchedMinor, rosterMemberMatches } from "@/modules/youth-accounts/roster-match";

const NOW = new Date("2027-03-01T18:00:00Z");
const member = (overrides: Record<string, unknown> = {}) => ({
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
    db.account.mockResolvedValue({ id: "acct-1" });
  });

  it("applies while the switch is on", async () => {
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(true);
  });

  it("does nothing while the switch is off", async () => {
    db.settings.mockResolvedValue({ youthAccountsEnabled: false });
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(false);
    expect(db.members).not.toHaveBeenCalled();
  });

  it("leaves out an account with a role or a cleared match", async () => {
    db.account.mockResolvedValue(null);
    await expect(isRosterMatchedMinor(teen, NOW)).resolves.toBe(false);
    expect(db.account.mock.calls[0][0].where).toMatchObject({
      youthMatchClearedAt: null, youthAccount: { is: null }, linkedUser: { is: null }, clubDirectorGrants: { none: { revokedAt: null } },
    });
  });
});

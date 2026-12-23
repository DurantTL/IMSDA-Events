import { beforeEach, describe, expect, it, vi } from "vitest";

/** Synthetic people only. */
const mocks = vi.hoisted(() => ({
  account: vi.fn(),
  grants: vi.fn(),
  persons: vi.fn(),
  roster: vi.fn(),
  checkMatches: vi.fn(),
  standing: vi.fn(),
  registrationMinor: vi.fn(),
  youthLimited: vi.fn(),
  openBirthDate: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    attendeeAccount: { findUnique: mocks.account },
    clubDirectorGrant: { findMany: mocks.grants },
    person: { findMany: mocks.persons },
    clubRosterMember: { findMany: mocks.roster },
    backgroundCheckMatch: { findMany: mocks.checkMatches },
  }),
}));
vi.mock("@/modules/background-checks/repository", () => ({
  namesAgree: (typed: string, person: { firstName: string; lastName: string }) => typed === `${person.firstName} ${person.lastName}`,
  screeningStandingForPerson: mocks.standing,
  registrationShowsMinor: mocks.registrationMinor,
}));
vi.mock("@/modules/youth-accounts/roster-match", () => ({ isYouthLimitedAccountId: mocks.youthLimited }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrLocked: mocks.openBirthDate }));

import { clubChatEligibility } from "@/modules/club-chat/eligibility";

const NOW = new Date("2027-01-15T18:00:00Z");

const account = (extra: Record<string, unknown> = {}) => ({
  email: "dana@example.test", displayName: "Dana Reyes", firstName: "Dana", lastName: "Reyes",
  status: "ACTIVE", emailVerifiedAt: new Date("2026-01-01"), disabledAt: null, youthAccount: null,
  personLink: { personId: "p1" }, ...extra,
});

const row = (extra: Record<string, unknown> = {}) => ({
  clubYear: "2026-27", status: "ACTIVE", personId: "p1", attendeeType: "STAFF", sealedBirthDate: null, reportedAge: null,
  createdAt: new Date("2026-09-01"), organization: { type: "CLUB", isActive: true, guestEventId: null },
  person: { firstName: "Dana", lastName: "Reyes" }, contact: null, parents: [], guardians: [], parentSignups: [], ...extra,
});

/** Roster reads: by club (director), by contact address, and by person. */
function roster({ person = [] as unknown[], contact = [] as unknown[] } = {}) {
  mocks.roster.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    if (where.contact) return contact;
    if (where.personId) return person;
    return [];
  });
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.account.mockResolvedValue(account());
  mocks.grants.mockResolvedValue([{ organizationId: "club-1" }]);
  mocks.persons.mockResolvedValue([]);
  roster();
  mocks.checkMatches.mockResolvedValue([]);
  mocks.standing.mockResolvedValue("PASS");
  mocks.registrationMinor.mockResolvedValue(false);
  mocks.youthLimited.mockResolvedValue(false);
  mocks.openBirthDate.mockImplementation((value: string) => (value === "locked" ? { locked: true } : { locked: false, birthDate: value }));
});

const check = () => clubChatEligibility("a1", NOW);
const reason = async () => {
  const result = await check();
  return result.eligible ? "ELIGIBLE" : result.reason;
};

describe("club groups eligibility", () => {
  it("allows a verified adult leader with passing screening", async () => {
    expect(await check()).toEqual({ eligible: true });
  });

  it.each([
    ["no account", null],
    ["not verified", account({ emailVerifiedAt: null })],
    ["disabled", account({ disabledAt: new Date() })],
    ["pending", account({ status: "PENDING_VERIFICATION" })],
  ])("refuses an account: %s", async (_label, value) => {
    mocks.account.mockResolvedValue(value);
    expect(await reason()).toBe("UNVERIFIED");
  });

  it("refuses any youth account", async () => {
    mocks.account.mockResolvedValue(account({ youthAccount: { accountId: "a1" } }));
    expect(await reason()).toBe("YOUTH_ACCOUNT");
  });

  it("refuses an account under the youth roster limits", async () => {
    mocks.youthLimited.mockResolvedValue(true);
    expect(await reason()).toBe("UNDER_18");
  });

  it.each([
    ["a roster birth date under 18", row({ sealedBirthDate: "2010-05-01" })],
    ["a birth date that cannot be read", row({ sealedBirthDate: "locked" })],
    ["a parent signup birth date under 18", row({ parentSignups: [{ sealedBirthDate: "2012-01-01" }] })],
    ["a reported age under 18", row({ reportedAge: 15 })],
    ["a recent youth row without a date", row({ attendeeType: "YOUTH" })],
  ])("refuses a minor by %s, even with a director role", async (_label, member) => {
    roster({ person: [member] });
    expect(await reason()).toBe("UNDER_18");
  });

  it("lets an adult birth date through, and ignores an old youth row once dated", async () => {
    roster({ person: [row({ sealedBirthDate: "1980-05-01" }), row({ clubYear: "2012-13", attendeeType: "YOUTH" })] });
    expect(await reason()).toBe("ELIGIBLE");
  });

  it("refuses a minor whose own roster address is the account's, whatever the name", async () => {
    roster({ contact: [row({ personId: "kid", person: { firstName: "Sam", lastName: "Lee" }, sealedBirthDate: "2013-01-01" })] });
    expect(await reason()).toBe("UNDER_18");
  });

  it("does not take a child's row under a parent's address as the parent", async () => {
    roster({ contact: [row({ personId: "kid", person: { firstName: "Sam", lastName: "Lee" }, sealedBirthDate: "2013-01-01", parents: [{ email: "Dana@example.test" }] })] });
    expect(await reason()).toBe("ELIGIBLE");
  });

  it("refuses on a screening list birth date or a registration answer under 18", async () => {
    mocks.checkMatches.mockResolvedValue([{ entry: { sealedBirthDate: "2011-01-01" } }]);
    expect(await reason()).toBe("UNDER_18");
    mocks.checkMatches.mockResolvedValue([]);
    mocks.registrationMinor.mockResolvedValue(true);
    expect(await reason()).toBe("UNDER_18");
  });

  it("needs a club role: a director grant or a current STAFF roster row", async () => {
    mocks.grants.mockResolvedValue([]);
    expect(await reason()).toBe("NO_CLUB_ROLE");
    roster({ person: [row()] });
    expect(await reason()).toBe("ELIGIBLE");
    for (const other of [row({ attendeeType: "ADULT" }), row({ status: "REMOVED" }), row({ clubYear: "2025-26" }), row({ organization: { type: "CLUB", isActive: true, guestEventId: "e1" } }), row({ organization: { type: "CLUB", isActive: false, guestEventId: null } })]) {
      roster({ person: [other] });
      expect(await reason()).toBe("NO_CLUB_ROLE");
    }
  });

  it("asks only for unrevoked, in-date grants on active conference clubs", async () => {
    await check();
    expect(mocks.grants.mock.calls[0]![0].where).toMatchObject({ revokedAt: null, effectiveFrom: { lte: NOW }, organization: { type: "CLUB", isActive: true, guestEventId: null } });
  });

  it.each(["FAIL", "NO_RECORD"])("refuses screening that is %s", async (standing) => {
    mocks.standing.mockResolvedValue(standing);
    expect(await reason()).toBe("SCREENING");
  });

  it("refuses when any record for the person fails", async () => {
    mocks.persons.mockResolvedValue([{ id: "p2", firstName: "Dana", lastName: "Reyes" }]);
    mocks.standing.mockImplementation(async (id: string) => (id === "p2" ? "FAIL" : "PASS"));
    expect(await reason()).toBe("SCREENING");
  });

  it("never borrows screening from a differently named person at the same address", async () => {
    mocks.account.mockResolvedValue(account({ personLink: null }));
    mocks.persons.mockResolvedValue([{ id: "spouse", firstName: "Alex", lastName: "Reyes" }]);
    expect(await reason()).toBe("SCREENING");
    expect(mocks.standing).not.toHaveBeenCalled();
  });
});

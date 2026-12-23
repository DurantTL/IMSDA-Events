import { beforeEach, describe, expect, it, vi } from "vitest";

/** Synthetic people only. The database is a small in-memory one, so queries are answered by what they ask for. */
const mocks = vi.hoisted(() => ({
  account: vi.fn(),
  grants: vi.fn(),
  history: vi.fn(),
  checkMatches: vi.fn(),
  standing: vi.fn(),
  registrationMinor: vi.fn(),
  youthLimited: vi.fn(),
  openBirthDate: vi.fn(),
  people: [] as Array<Record<string, unknown>>,
  rows: [] as Array<Record<string, unknown>>,
}));

type Match = { startsWith: string; endsWith: string };
type Row = { personId: string; status: string; attendeeType: string; organization: { id: string }; contact: { email: string } | null };
type RosterWhere = {
  contact?: { is: { OR: Array<{ email: Match }> } };
  personId?: { in: string[] };
  organizationId?: { in: string[] };
  attendeeType?: { in: string[] };
};
const hit = (value: unknown, filters: Match[]) => typeof value === "string"
  && filters.some((filter) => value.toLowerCase().startsWith(filter.startsWith) && value.toLowerCase().endsWith(filter.endsWith));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    attendeeAccount: { findUnique: mocks.account },
    clubDirectorGrant: { findMany: mocks.grants },
    attendeeProfileChange: { findMany: mocks.history },
    person: {
      findMany: async ({ where }: { where: { id?: { in: string[] }; OR?: Array<{ normalizedEmail: Match }> } }) => (where.id
        ? mocks.people.filter((person) => where.id!.in.includes(person.id as string))
        : mocks.people.filter((person) => hit(person.normalizedEmail, where.OR!.map((entry) => entry.normalizedEmail)))),
    },
    clubRosterMember: {
      findMany: async ({ where }: { where: RosterWhere }) => {
        const named = (mocks.rows as Row[]).map((row) => ({ ...row, person: mocks.people.find((person) => person.id === row.personId) ?? null }));
        if (where.contact) return named.filter((row) => hit(row.contact?.email, where.contact!.is.OR.map((entry: { email: Match }) => entry.email)));
        if (where.personId) return named.filter((row) => where.personId!.in.includes(row.personId));
        return named.filter((row) => where.organizationId!.in.includes(row.organization.id) && row.status === "ACTIVE" && where.attendeeType!.in.includes(row.attendeeType));
      },
    },
    backgroundCheckMatch: { findMany: mocks.checkMatches },
  }),
}));
vi.mock("@/modules/background-checks/repository", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/modules/background-checks/repository")>(),
  screeningStandingForPerson: mocks.standing,
  registrationShowsMinor: mocks.registrationMinor,
}));
vi.mock("@/modules/youth-accounts/roster-match", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/modules/youth-accounts/roster-match")>(),
  isYouthLimitedAccountId: mocks.youthLimited,
}));
vi.mock("@/modules/club-rosters/birth-dates", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/modules/club-rosters/birth-dates")>(),
  openBirthDateOrLocked: mocks.openBirthDate,
}));

import { clubChatEligibility, listChatMemberRecords } from "@/modules/club-chat/eligibility";

const NOW = new Date("2027-01-15T18:00:00Z");
const CLUB = { id: "club-1", name: "Cedar Club", type: "CLUB", isActive: true, guestEventId: null };

const account = (extra: Record<string, unknown> = {}) => ({
  id: "a1", email: "dana@example.test", displayName: "Dana Reyes", firstName: "Dana", lastName: "Reyes",
  status: "ACTIVE", emailVerifiedAt: new Date("2026-01-01"), disabledAt: null, youthAccount: null,
  personLink: null, ...extra,
});

const person = (id: string, firstName: string, lastName: string, normalizedEmail: string | null = null, linkedTo: string[] = []) =>
  ({ id, firstName, lastName, normalizedEmail, attendeeAccountLinks: linkedTo.map((accountId) => ({ accountId })) });

const row = (extra: Record<string, unknown> = {}) => ({
  clubYear: "2026-27", status: "ACTIVE", personId: "p1", attendeeType: "STAFF", sealedBirthDate: null, reportedAge: null,
  createdAt: new Date("2026-09-01"), organization: CLUB, contact: null, parents: [], guardians: [], parentSignups: [], ...extra,
});

/** Passing records by id; anything else has no record. */
const screening = (results: Record<string, "PASS" | "FAIL">) => mocks.standing.mockImplementation(async (id: string) => results[id] ?? "NO_RECORD");

beforeEach(() => {
  for (const mock of Object.values(mocks)) if (typeof mock === "function") mock.mockReset();
  mocks.people.length = 0;
  mocks.rows.length = 0;
  mocks.people.push(person("p1", "Dana", "Reyes", "dana@example.test"));
  mocks.account.mockResolvedValue(account());
  mocks.grants.mockResolvedValue([{ organizationId: "club-1" }]);
  mocks.history.mockResolvedValue([]);
  mocks.checkMatches.mockResolvedValue([]);
  screening({ p1: "PASS" });
  mocks.registrationMinor.mockResolvedValue(false);
  mocks.youthLimited.mockResolvedValue(false);
  mocks.openBirthDate.mockImplementation((value: string) => (value === "locked" ? { locked: true } : { locked: false, birthDate: value }));
});

const check = (personId = "p1") => clubChatEligibility("a1", personId, NOW);
const reason = async (personId = "p1") => {
  const result = await check(personId);
  return result.eligible ? "ELIGIBLE" : result.reason;
};

describe("club groups eligibility", () => {
  it("allows a verified adult leader whose chosen record passes screening", async () => {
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

  it("refuses a youth account and an account under the youth roster limits", async () => {
    mocks.account.mockResolvedValue(account({ youthAccount: { accountId: "a1" } }));
    expect(await reason()).toBe("YOUTH_ACCOUNT");
    mocks.account.mockResolvedValue(account());
    mocks.youthLimited.mockResolvedValue(true);
    expect(await reason()).toBe("UNDER_18");
  });

  it.each([
    ["a roster birth date under 18", { sealedBirthDate: "2010-05-01" }],
    ["a birth date that cannot be read", { sealedBirthDate: "locked" }],
    ["a parent signup birth date under 18", { parentSignups: [{ sealedBirthDate: "2012-01-01" }] }],
    ["a reported age under 18", { reportedAge: 15 }],
    ["a recent youth row without a date", { attendeeType: "YOUTH" }],
  ])("refuses a minor by %s, even with a director role", async (_label, extra) => {
    mocks.rows.push(row(extra));
    expect(await reason()).toBe("UNDER_18");
  });

  it("lets an adult birth date through, and ignores an old youth row once dated", async () => {
    mocks.rows.push(row({ sealedBirthDate: "1980-05-01" }), row({ clubYear: "2012-13", attendeeType: "YOUTH" }));
    expect(await reason()).toBe("ELIGIBLE");
  });

  it("refuses a minor whose own roster address is the account's, whatever the name, and leaves a child under a parent's address alone", async () => {
    mocks.people.push(person("kid", "Sam", "Lee"));
    mocks.rows.push(row({ personId: "kid", contact: { email: "dana@example.test" }, sealedBirthDate: "2013-01-01" }));
    expect(await reason()).toBe("UNDER_18");
    mocks.rows[0]!.parents = [{ email: "Dana@example.test" }];
    expect(await reason()).toBe("ELIGIBLE");
  });

  it("refuses on a screening list birth date or a registration answer under 18", async () => {
    mocks.checkMatches.mockResolvedValue([{ entry: { sealedBirthDate: "2011-01-01" } }]);
    expect(await reason()).toBe("UNDER_18");
    mocks.checkMatches.mockResolvedValue([]);
    mocks.registrationMinor.mockResolvedValue(true);
    expect(await reason()).toBe("UNDER_18");
  });

  it("needs a club role: a director grant or a current STAFF roster row on the chosen record", async () => {
    mocks.grants.mockResolvedValue([]);
    expect(await reason()).toBe("NO_CLUB_ROLE");
    mocks.rows.push(row());
    expect(await reason()).toBe("ELIGIBLE");
    for (const extra of [{ attendeeType: "ADULT" }, { status: "REMOVED" }, { clubYear: "2025-26" }, { organization: { ...CLUB, guestEventId: "e1" } }, { organization: { ...CLUB, isActive: false } }]) {
      mocks.rows.splice(0, 1, row(extra));
      expect(await reason()).toBe("NO_CLUB_ROLE");
    }
  });

  it("asks only for unrevoked, in-date grants on active conference clubs", async () => {
    await check();
    expect(mocks.grants.mock.calls[0]![0].where).toMatchObject({ revokedAt: null, effectiveFrom: { lte: NOW }, organization: { type: "CLUB", isActive: true, guestEventId: null } });
  });

  it.each(["FAIL", "NO_RECORD"])("refuses screening that is %s on the chosen record", async (standing) => {
    mocks.standing.mockResolvedValue(standing);
    expect(await reason()).toBe("SCREENING");
  });

  describe("the chosen record", () => {
    beforeEach(() => {
      // A relative shares the address and has passing screening; the account holder has none.
      mocks.people.push(person("p2", "Alex", "Reyes", "dana@example.test"));
      screening({ p2: "PASS" });
    });

    it("is the only one that can pass, whatever the account is named", async () => {
      expect(await reason("p1")).toBe("SCREENING");
      for (const name of ["Alex Reyes", "Dana Alex Reyes"]) {
        mocks.account.mockResolvedValue(account({ displayName: name, firstName: name.split(" ")[0] }));
        expect(await reason("p1")).toBe("SCREENING");
      }
    });

    it("still counts a failed record under a past name after a rename", async () => {
      mocks.account.mockResolvedValue(account({ displayName: "Alex Reyes", firstName: "Alex" }));
      mocks.history.mockResolvedValue([{ field: "firstName", oldValue: "Dana" }]);
      screening({ p1: "FAIL", p2: "PASS" });
      expect(await reason("p2")).toBe("SCREENING");
    });

    it("counts every same-named relative a two-name account could mean", async () => {
      mocks.account.mockResolvedValue(account({ displayName: "Dana Alex Reyes", firstName: "Dana Alex" }));
      screening({ p1: "FAIL", p2: "PASS" });
      expect(await reason("p2")).toBe("SCREENING");
    });

    it("is refused once nothing ties it to the account, such as after an email change", async () => {
      mocks.grants.mockResolvedValue([]);
      mocks.rows.push(row({ personId: "p2" }));
      expect(await reason("p2")).toBe("ELIGIBLE");
      mocks.account.mockResolvedValue(account({ email: "new@example.test" }));
      mocks.history.mockResolvedValue([{ field: "email", oldValue: "dana@example.test" }]);
      expect(await reason("p2")).toBe("RECORD");
    });

    it("is not tied by a name alone, and a record that is gone or linked elsewhere does not count", async () => {
      mocks.people.push(person("p3", "Dana", "Reyes"));
      screening({ p1: "PASS", p3: "PASS" });
      expect(await reason("p3")).toBe("RECORD");
      expect(await reason("gone")).toBe("RECORD");
      mocks.people.splice(1, 1, person("p2", "Alex", "Reyes", "dana@example.test", ["other-account"]));
      screening({ p2: "PASS" });
      expect(await reason("p2")).toBe("RECORD");
    });

    it("may be tied by the account link or by a current roster of a club the account leads", async () => {
      mocks.account.mockResolvedValue(account({ email: "new@example.test", personLink: { personId: "p1" } }));
      screening({ p1: "PASS", p2: "PASS" });
      expect(await reason("p1")).toBe("ELIGIBLE");
      mocks.rows.push(row({ personId: "p2", attendeeType: "ADULT" }));
      expect(await reason("p2")).toBe("ELIGIBLE");
      mocks.grants.mockResolvedValue([]);
      expect(await reason("p2")).toBe("RECORD");
    });
  });

  it("finds earlier evidence through +tag and Gmail dot forms of the address", async () => {
    mocks.account.mockResolvedValue(account({ email: "dana.reyes+club@gmail.com" }));
    mocks.people.splice(0, 1, person("p1", "Dana", "Reyes", "danareyes@googlemail.com"), person("p9", "Dana", "Reyes", "d.anareyes@gmail.com"));
    screening({ p1: "PASS", p9: "FAIL" });
    expect(await reason("p1")).toBe("SCREENING");
    screening({ p1: "PASS" });
    expect(await reason("p1")).toBe("ELIGIBLE");
  });

  it("offers staff only the records tied to the account, saying how, with no screening details", async () => {
    mocks.people.push(person("p2", "Alex", "Reyes", "dana@example.test"), person("p3", "Dana", "Reyes"), person("p4", "Robin", "Okafor"));
    mocks.rows.push(row({ personId: "p4" }));
    expect(await listChatMemberRecords("a1", NOW)).toEqual([
      { personId: "p2", name: "Alex Reyes", ties: ["Same email address"] },
      { personId: "p1", name: "Dana Reyes", ties: ["Same email address"] },
      { personId: "p4", name: "Robin Okafor", ties: ["On the roster of Cedar Club"] },
    ]);
    expect(mocks.standing).not.toHaveBeenCalled();
  });
});

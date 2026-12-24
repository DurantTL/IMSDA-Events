import { beforeEach, describe, expect, it, vi } from "vitest";

/** Synthetic people only. The database is a small in-memory one, so queries are answered by what they ask for. */
const mocks = vi.hoisted(() => ({
  account: vi.fn(),
  grants: vi.fn(),
  history: vi.fn(),
  checkMatches: vi.fn(),
  standing: vi.fn(),
  registrationMinor: vi.fn(),
  staffUser: vi.fn(),
  coordinator: vi.fn(),
  clubsAdmin: vi.fn(),
  youthAdmin: vi.fn(),
  youthLimited: vi.fn(),
  openBirthDate: vi.fn(),
  people: [] as Array<Record<string, unknown>>,
  rows: [] as Array<Record<string, unknown>>,
  merges: [] as Array<{ primaryPersonId: string; secondaryPersonId: string; state: string }>,
}));

type Row = { id?: string; personId: string; status: string; attendeeType: string; organization: { id: string }; contact: { email: string } | null };
type RosterWhere = { OR?: Array<{ parents?: { some: { email: { equals: string } } } }>; id?: { in: string[] }; personId?: { in: string[] }; organizationId?: { in: string[] }; attendeeType?: { in: string[] } };
type MergeWhere = { primaryPersonId?: { in: string[] }; secondaryPersonId?: { in: string[] }; state: string };

const rosterRows = () => (mocks.rows as Row[]).map((row, index) => ({
  ...row,
  id: `row-${index}`,
  person: (mocks.people.find((person) => person.id === row.personId) ?? null) as Record<string, unknown> | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    // The two mailbox lookups: the pattern is applied here as the database would.
    $queryRaw: async (sql: TemplateStringsArray, pattern: string) => {
      const found = (value: unknown) => typeof value === "string" && new RegExp(pattern).test(value.trim().toLowerCase());
      return sql.join("").includes("ClubRosterMemberContact")
        ? rosterRows().filter((row) => found(row.contact?.email)).map(({ id }) => ({ id }))
        : mocks.people.filter((person) => found(person.normalizedEmail)).map(({ id }) => ({ id }));
    },
    attendeeAccount: { findUnique: mocks.account },
    clubDirectorGrant: { findMany: mocks.grants },
    attendeeProfileChange: { findMany: mocks.history },
    person: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => mocks.people.filter((person) => where.id.in.includes(person.id as string)) },
    personMerge: {
      findMany: async ({ where }: { where: MergeWhere }) => mocks.merges.filter((merge) => merge.state === where.state
        && (where.primaryPersonId?.in.includes(merge.primaryPersonId) || where.secondaryPersonId?.in.includes(merge.secondaryPersonId))),
    },
    clubRosterMember: {
      findMany: async ({ where }: { where: RosterWhere }) => {
        const named = rosterRows();
        if (where.OR) {
          const at = (where.OR[0]!.parents!.some.email.equals).toLowerCase();
          return named.filter((row) => {
            const family = row as unknown as { parents: Array<{ email: string }>; guardians: Array<{ email: string }> };
            return [...family.parents, ...family.guardians].some((contact) => contact.email.toLowerCase() === at);
          });
        }
        if (where.id) return named.filter((row) => where.id!.in.includes(row.id));
        if (where.personId) return named.filter((row) => where.personId!.in.includes(row.personId));
        return named.filter((row) => where.organizationId!.in.includes(row.organization.id) && row.status === "ACTIVE" && where.attendeeType!.in.includes(row.attendeeType));
      },
    },
    backgroundCheckMatch: { findMany: mocks.checkMatches },
    user: { findUnique: mocks.staffUser },
    areaCoordinatorGrant: { findUnique: mocks.coordinator },
  }),
}));
vi.mock("@/modules/access/admin-roles", () => ({ isActiveClubsAdministrator: mocks.clubsAdmin, isActiveYouthAdministrator: mocks.youthAdmin }));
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

import { clubChatEligibility, clubChatStanding, listChatMemberRecords } from "@/modules/club-chat/eligibility";

const NOW = new Date("2027-01-15T18:00:00Z");
const CLUB = { id: "club-1", name: "Cedar Club", type: "CLUB", clubKind: "PATHFINDER", isActive: true, guestEventId: null };
const GRANT = { organizationId: "club-1", organization: { clubKind: "PATHFINDER" } };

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
  mocks.merges.length = 0;
  mocks.people.push(person("p1", "Dana", "Reyes", "dana@example.test"));
  mocks.account.mockResolvedValue(account());
  mocks.grants.mockResolvedValue([GRANT]);
  mocks.staffUser.mockResolvedValue(null);
  mocks.coordinator.mockResolvedValue(null);
  mocks.clubsAdmin.mockResolvedValue(false);
  mocks.youthAdmin.mockResolvedValue(false);
  mocks.history.mockResolvedValue([]);
  mocks.checkMatches.mockResolvedValue([]);
  screening({ p1: "PASS" });
  mocks.registrationMinor.mockResolvedValue(false);
  mocks.youthLimited.mockResolvedValue(false);
  mocks.openBirthDate.mockImplementation((value: string) => (value === "locked" ? { locked: true } : { locked: false, birthDate: value }));
});

const check = (personId = "p1", accountEmail = "dana@example.test", ministry: "PATHFINDER" | "ADVENTURER" = "PATHFINDER") => clubChatEligibility("a1", { personId, accountEmail, ministry }, NOW);
const reason = async (personId = "p1", accountEmail?: string) => {
  const result = await check(personId, accountEmail);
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

  it("needs a club role: a director grant or a current STAFF or ADULT roster row on the chosen record", async () => {
    mocks.grants.mockResolvedValue([]);
    expect(await reason()).toBe("NO_CLUB_ROLE");
    mocks.rows.push(row());
    expect(await reason()).toBe("ELIGIBLE");
    mocks.rows.splice(0, 1, row({ attendeeType: "ADULT" }));
    expect(await reason()).toBe("ELIGIBLE");
    for (const extra of [{ status: "REMOVED" }, { clubYear: "2025-26" }, { organization: { ...CLUB, guestEventId: "e1" } }, { organization: { ...CLUB, isActive: false } }]) {
      mocks.rows.splice(0, 1, row(extra));
      expect(await reason()).toBe("NO_CLUB_ROLE");
    }
  });

  describe("the group's ministry", () => {
    const adventurer = () => check("p1", "dana@example.test", "ADVENTURER");

    it("needs the director grant or roster place to be in a club of that ministry", async () => {
      expect(await adventurer()).toEqual({ eligible: false, reason: "NO_CLUB_ROLE" });
      mocks.grants.mockResolvedValue([{ ...GRANT, organization: { clubKind: "ADVENTURER" } }]);
      expect(await adventurer()).toEqual({ eligible: true });
      expect(await reason()).toBe("NO_CLUB_ROLE");
      mocks.grants.mockResolvedValue([]);
      mocks.rows.push(row({ organization: { ...CLUB, clubKind: "ADVENTURER" } }));
      expect(await adventurer()).toEqual({ eligible: true });
      expect(await reason()).toBe("NO_CLUB_ROLE");
    });

    it("counts an Area Coordinator of that ministry while the grant stands", async () => {
      mocks.grants.mockResolvedValue([]);
      const grant = { ministries: ["ADVENTURER"], revokedAt: null, expiresAt: null };
      mocks.coordinator.mockResolvedValue(grant);
      expect(await adventurer()).toEqual({ eligible: true });
      expect(await reason()).toBe("NO_CLUB_ROLE");
      for (const ended of [{ revokedAt: new Date("2027-01-01") }, { expiresAt: new Date("2027-01-01") }]) {
        mocks.coordinator.mockResolvedValue({ ...grant, ...ended });
        expect(await adventurer()).toEqual({ eligible: false, reason: "NO_CLUB_ROLE" });
      }
    });

    it("counts conference club staff through their linked staff account, in either ministry", async () => {
      mocks.grants.mockResolvedValue([]);
      mocks.staffUser.mockResolvedValue({ id: "u1", globalRole: null, accountStatus: "ACTIVE" });
      expect(await reason()).toBe("NO_CLUB_ROLE");
      for (const holds of [mocks.clubsAdmin, mocks.youthAdmin]) {
        holds.mockResolvedValue(true);
        expect(await adventurer()).toEqual({ eligible: true });
        holds.mockResolvedValue(false);
      }
      mocks.staffUser.mockResolvedValue({ id: "u1", globalRole: "SYSTEM_ADMIN", accountStatus: "ACTIVE" });
      expect(await reason()).toBe("ELIGIBLE");
      mocks.staffUser.mockResolvedValue({ id: "u1", globalRole: "SYSTEM_ADMIN", accountStatus: "DISABLED" });
      expect(await reason()).toBe("NO_CLUB_ROLE");
    });

    it("does not let a coordinator or conference role skip age, screening or the record", async () => {
      mocks.coordinator.mockResolvedValue({ ministries: ["PATHFINDER"], revokedAt: null, expiresAt: null });
      mocks.registrationMinor.mockResolvedValue(true);
      expect(await reason()).toBe("UNDER_18");
      mocks.registrationMinor.mockResolvedValue(false);
      screening({});
      expect(await reason()).toBe("SCREENING");
      expect(await reason("gone")).toBe("RECORD");
    });

    it("says which ministries an adult may ask about, without needing screening, and none for a minor", async () => {
      screening({});
      expect(await clubChatStanding("a1", [], NOW)).toEqual(["PATHFINDER"]);
      mocks.grants.mockResolvedValue([]);
      expect(await clubChatStanding("a1", [], NOW)).toEqual([]);
      mocks.rows.push(row({ attendeeType: "ADULT", organization: { ...CLUB, clubKind: "ADVENTURER" } }));
      expect(await clubChatStanding("a1", [], NOW)).toEqual(["ADVENTURER"]);
      mocks.registrationMinor.mockResolvedValue(true);
      expect(await clubChatStanding("a1", [], NOW)).toBeNull();
    });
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

    it("is refused once the account's email is no longer the one approved, even for a club director", async () => {
      Object.assign(mocks.people.find((entry) => entry.id === "p2")!, { firstName: "Dana", lastName: "Reyes" });
      mocks.rows.push(row({ personId: "p2" }));
      expect(await reason("p2")).toBe("ELIGIBLE");
      mocks.account.mockResolvedValue(account({ email: "new@example.test" }));
      expect(await reason("p2")).toBe("EMAIL");
      expect(await reason("p2", "new@example.test")).toBe("ELIGIBLE");
      mocks.grants.mockResolvedValue([]);
      expect(await reason("p2", "new@example.test")).toBe("RECORD");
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

    it("must be the linked person, or merged with them, when the account has a person link", async () => {
      Object.assign(mocks.people.find((entry) => entry.id === "p2")!, { firstName: "Dana", lastName: "Reyes" });
      mocks.account.mockResolvedValue(account({ personLink: { personId: "p1" } }));
      mocks.rows.push(row({ personId: "p2" }));
      screening({ p1: "PASS", p2: "PASS" });
      expect(await reason("p1")).toBe("ELIGIBLE");
      expect(await reason("p2")).toBe("RECORD");
      expect((await listChatMemberRecords("a1", NOW)).map((record) => record.personId)).toEqual(["p1"]);
      mocks.merges.push({ primaryPersonId: "p1", secondaryPersonId: "p2", state: "ACTIVE" });
      expect(await reason("p2")).toBe("ELIGIBLE");
      mocks.merges[0]!.state = "REVERSED";
      expect(await reason("p2")).toBe("RECORD");
    });
  });

  describe("merged person records", () => {
    beforeEach(() => {
      mocks.people.push(person("old", "D", "Ruiz"));
      mocks.merges.push({ primaryPersonId: "p1", secondaryPersonId: "old", state: "ACTIVE" });
    });

    it("count for age and failed screening", async () => {
      mocks.rows.push(row({ personId: "old", organization: { ...CLUB, id: "elsewhere" }, sealedBirthDate: "2012-01-01" }));
      expect(await reason()).toBe("UNDER_18");
      mocks.rows.length = 0;
      screening({ p1: "PASS", old: "FAIL" });
      expect(await reason()).toBe("SCREENING");
      expect(mocks.registrationMinor.mock.lastCall![0]).toContain("old");
    });

    it("count for a link to another account", async () => {
      mocks.people.splice(1, 1, person("old", "D", "Ruiz", null, ["other-account"]));
      expect(await reason()).toBe("RECORD");
      expect(await listChatMemberRecords("a1", NOW)).toEqual([]);
    });

    it("never lend a pass to the chosen record", async () => {
      screening({ old: "PASS" });
      expect(await reason()).toBe("SCREENING");
    });
  });

  it.each([
    ["a child row under a parent's address with the account's name", { contact: { email: "dana@example.test" }, parents: [{ email: "dana@example.test" }] }],
    ["the same through a guardian entry", { contact: { email: "Dana+home@example.test" }, guardians: [{ email: "dana@example.test" }] }],
  ])("refuses on %s", async (_label, extra) => {
    mocks.people.push(person("p5", "Dana", "Reyes"));
    mocks.rows.push(row({ personId: "p5", sealedBirthDate: "2013-01-01", organization: { ...CLUB, id: "elsewhere" }, ...extra }));
    expect(await reason()).toBe("UNDER_18");
  });

  it("finds evidence through +tag and Gmail dot forms of the address, and no other mailbox", async () => {
    mocks.account.mockResolvedValue(account({ email: "dana.reyes+club@gmail.com" }));
    mocks.people.splice(0, 1, person("p1", "Dana", "Reyes", "danareyes@googlemail.com"), person("p9", "Dana", "Reyes", "d.anareyes@gmail.com"));
    screening({ p1: "PASS", p9: "FAIL" });
    expect(await reason("p1", "dana.reyes+club@gmail.com")).toBe("SCREENING");
    mocks.people.splice(1, 1, person("p9", "Dana", "Reyes", "danareyesx@gmail.com"), person("p10", "Dana", "Reyes", "danareyes@gmail.org"));
    screening({ p1: "PASS", p9: "FAIL", p10: "FAIL" });
    expect(await reason("p1", "dana.reyes+club@gmail.com")).toBe("ELIGIBLE");
  });

  it("offers staff only the records tied to the account, saying how, with no screening details", async () => {
    mocks.people.push(person("p2", "Alex", "Reyes", "dana@example.test"), person("p3", "Dana", "Reyes"), person("p4", "Robin", "Okafor"));
    mocks.rows.push(row({ personId: "p4" }));
    expect(await listChatMemberRecords("a1", NOW)).toEqual([
      { personId: "p2", name: "Alex Reyes", ties: ["Same email address"], nameDiffers: true },
      { personId: "p1", name: "Dana Reyes", ties: ["Same email address"], nameDiffers: false },
      { personId: "p4", name: "Robin Okafor", ties: ["On the roster of Cedar Club"], nameDiffers: true },
    ]);
    expect(mocks.standing).not.toHaveBeenCalled();
  });

  describe("the account name", () => {
    it("must be the chosen record's name", async () => {
      mocks.account.mockResolvedValue(account({ displayName: "Sam Reyes", firstName: "Sam" }));
      expect(await reason("p1")).toBe("NAME");
      mocks.account.mockResolvedValue(account({ displayName: "Dana Sam Reyes", firstName: "Dana Sam" }));
      expect(await reason("p1")).toBe("NAME");
    });

    it("counts a child listed under a parent's address when the name agrees", async () => {
      mocks.people.push(person("p9", "Dana", "Reyes"));
      mocks.rows.push(row({ personId: "p9", attendeeType: "YOUTH", sealedBirthDate: "2013-05-01", parents: [{ email: "dana@example.test" }] }));
      expect(await reason("p1")).toBe("UNDER_18");
    });
  });

  describe("names in any script", () => {
    const named = (firstName: string, lastName: string) => mocks.account.mockResolvedValue(account({ displayName: `${firstName} ${lastName}`, firstName, lastName }));
    const record = (firstName: string, lastName: string) => mocks.people.splice(0, 1, person("p1", firstName, lastName, "dana@example.test"));

    it.each([["王", "小明"], ["Анна", "Петрова"], ["कमला", "शर्मा"], ["Dana", "王"]])("passes a matching name (%s %s)", async (first, last) => {
      named(first, last);
      record(first, last);
      expect(await reason()).toBe("ELIGIBLE");
    });

    it.each([
      [["王", "小明"], ["李", "小红"]],
      [["Dana", "王"], ["Dana", "李"]],
      [["कमला", "शर्मा"], ["कमल", "शर्मा"]],
      [["Анна", "Петрова"], ["Инна", "Петрова"]],
    ])("never treats %j as %j", async ([first, last], [otherFirst, otherLast]) => {
      named(first!, last!);
      record(otherFirst!, otherLast!);
      expect(await reason()).toBe("NAME");
    });

    it("refuses a name with nothing to compare", async () => {
      named("-", "-");
      record("-", "-");
      expect(await reason()).toBe("NAME");
    });

    it.each([["王", "小明"], ["Анна", "Петрова"], ["Dana", "王"]])("reads a child listed under a parent's address (%s %s)", async (first, last) => {
      named(first, last);
      record(first, last);
      mocks.people.push(person("kid", first, last));
      mocks.rows.push(row({ personId: "kid", attendeeType: "YOUTH", sealedBirthDate: "2013-05-01", parents: [{ email: "dana@example.test" }] }));
      expect(await reason()).toBe("UNDER_18");
      expect(await clubChatStanding("a1", [], NOW)).toBeNull();
    });
  });

  it("reads a child's record that adds the name in another script", async () => {
    mocks.people.push(person("kid", "Dana (Дана)", "Reyes"));
    mocks.rows.push(row({ personId: "kid", attendeeType: "YOUTH", sealedBirthDate: "2013-05-01", parents: [{ email: "dana@example.test" }] }));
    expect(await reason("p1")).toBe("UNDER_18");
  });

  it("reads a record chosen for an earlier membership as a reason to refuse", async () => {
    mocks.people.push(person("old", "D", "Ruiz"));
    mocks.rows.push(row({ personId: "old", organization: { ...CLUB, id: "elsewhere" }, sealedBirthDate: "2012-01-01" }));
    expect(await clubChatStanding("a1", [], NOW)).toEqual(["PATHFINDER"]);
    expect(await clubChatStanding("a1", ["old"], NOW)).toBeNull();
  });
});

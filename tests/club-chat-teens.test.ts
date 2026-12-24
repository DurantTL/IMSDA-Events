import { beforeEach, describe, expect, it, vi } from "vitest";

/** Teens in club groups: who may take part, the parent's permission and the group safety rule. Synthetic ids only. */
const mocks = vi.hoisted(() => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() });
  const db = {
    platformSettings: model(), attendeeAccount: model(), youthAccount: model(), person: model(), personMerge: model(),
    clubRosterMember: model(), registrationAttendee: model(), backgroundCheckMatch: model(), clubChatMembership: model(), clubChatAgreementAcceptance: model(), clubChatAgreement: model(),
  };
  return { db, eligibility: vi.fn(), accepted: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.db }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({
  openBirthDateOrLocked: (value: string) => (value === "locked" ? { locked: true } : { locked: false, birthDate: value }),
  openBirthDateOrNull: (value: string | null) => value,
}));

import { clubYearFor } from "@/modules/club-rosters/domain";
import { PARENT_PERMISSION_VERSION } from "@/modules/club-chat/domain";
import { hasParentPermission, mayEnterClubChatAsTeen, readTeen, teenRefusal } from "@/modules/club-chat/teens";

const NOW = new Date("2027-01-15T18:00:00Z");
const BIRTH = "2012-03-01";
const on = { clubChatEnabled: true, clubChatTeensEnabled: true, youthAccountsEnabled: true };
const youth = (extra: Record<string, unknown> = {}) => ({
  id: "y1", personId: "p1", sealedBirthDate: BIRTH, approvedAt: new Date("2027-01-01"), declinedAt: null, switchedOffAt: null,
  chatPermissionAt: new Date("2027-01-02"), chatPermissionVersion: PARENT_PERMISSION_VERSION, chatPermissionWithdrawnAt: null, ...extra,
});
const account = (extra: Record<string, unknown> = {}) => ({ email: "teen@example.test", status: "ACTIVE", emailVerifiedAt: new Date("2027-01-01"), disabledAt: null, youthAccount: youth(extra) });
const place = { organizationId: "c1", organization: { clubKind: "PATHFINDER" } };
const rosterRow = (extra: Record<string, unknown> = {}) => ({ sealedBirthDate: BIRTH, reportedAge: null, createdAt: NOW, clubYear: clubYearFor(NOW), parentSignups: [], ...extra });

/** The roster is asked twice: every row for ages, then the current places. */
function roster(rows: unknown[] = [rosterRow()], places: unknown[] = [place]) {
  mocks.db.clubRosterMember.findMany.mockImplementation(async ({ where }: { where: { status?: string } }) => (where.status ? places : rows));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.db.platformSettings.findUnique.mockResolvedValue(on);
  mocks.db.attendeeAccount.findUnique.mockResolvedValue(account());
  mocks.db.personMerge.findMany.mockResolvedValue([]);
  mocks.db.person.findMany.mockResolvedValue([{ attendeeAccountLinks: [] }]);
  mocks.db.backgroundCheckMatch.findMany.mockResolvedValue([]);
  mocks.db.registrationAttendee.findMany.mockResolvedValue([]);
  roster();
});

const refusal = async () => {
  const read = await readTeen("a1", NOW);
  return read ? teenRefusal(read) : "adult rules";
};

describe("teens in club groups", () => {
  it("applies the adult rules unless all three switches are on", async () => {
    for (const key of Object.keys(on)) {
      mocks.db.platformSettings.findUnique.mockResolvedValue({ ...on, [key]: false });
      expect(await readTeen("a1", NOW)).toBeNull();
      expect(await mayEnterClubChatAsTeen({ minorYouth: true })).toBe(false);
    }
  });

  it("lets in an approved teen on a current roster with a parent's permission", async () => {
    expect(await refusal()).toBeNull();
    expect(await mayEnterClubChatAsTeen({ minorYouth: true })).toBe(true);
    // An ordinary account matched to a child on a roster stays out.
    expect(await mayEnterClubChatAsTeen({ minorYouth: true, youthMatched: true })).toBe(false);
  });

  it("refuses each missing piece", async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ approvedAt: null }, "YOUTH_ACCOUNT"],
      [{ switchedOffAt: NOW }, "YOUTH_ACCOUNT"],
      [{ declinedAt: NOW }, "YOUTH_ACCOUNT"],
      [{ sealedBirthDate: "2014-06-01" }, "TEEN_AGE"],
      [{ sealedBirthDate: "locked" }, "TEEN_AGE"],
      [{ chatPermissionAt: null }, "PARENT_PERMISSION"],
      [{ chatPermissionWithdrawnAt: NOW }, "PARENT_PERMISSION"],
      [{ chatPermissionVersion: PARENT_PERMISSION_VERSION + 1 }, "PARENT_PERMISSION"],
    ];
    for (const [extra, expected] of cases) {
      mocks.db.attendeeAccount.findUnique.mockResolvedValue(account(extra));
      expect([expected, await refusal()]).toEqual([expected, expected]);
    }
  });

  it("leaves an adult's youth account to the adult rules, which refuse it", async () => {
    mocks.db.attendeeAccount.findUnique.mockResolvedValue(account({ sealedBirthDate: "2000-01-01" }));
    expect(await readTeen("a1", NOW)).toBeNull();
  });

  it("refuses when records disagree about the age", async () => {
    roster([rosterRow({ sealedBirthDate: "2000-01-01" })]);
    expect(await refusal()).toBe("TEEN_AGE");
    roster([rosterRow({ sealedBirthDate: null, reportedAge: 30 })]);
    expect(await refusal()).toBe("TEEN_AGE");
    roster();
    mocks.db.backgroundCheckMatch.findMany.mockResolvedValue([{ entry: { sealedBirthDate: "1980-01-01" } }]);
    expect(await refusal()).toBe("TEEN_AGE");
  });

  it("reads registration answers, and refuses any reported age under 13", async () => {
    const answered = (ageOnEventDate: number) => [{ profileSnapshot: { ageOnEventDate }, formResponses: {}, event: { startsAt: NOW } }];
    mocks.db.registrationAttendee.findMany.mockResolvedValue(answered(40));
    expect(await refusal()).toBe("TEEN_AGE");
    mocks.db.registrationAttendee.findMany.mockResolvedValue(answered(14));
    expect(await refusal()).toBeNull();
    mocks.db.registrationAttendee.findMany.mockResolvedValue([]);
    roster([rosterRow({ reportedAge: 12 })]);
    expect(await refusal()).toBe("TEEN_AGE");
  });

  it("refuses someone on no current roster, or whose record is tied to another account", async () => {
    roster([rosterRow()], []);
    expect(await refusal()).toBe("NO_CLUB_ROLE");
    roster();
    mocks.db.person.findMany.mockResolvedValue([{ attendeeAccountLinks: [{ accountId: "a2" }] }]);
    expect(await refusal()).toBe("RECORD");
  });

  it("counts a permission only if given since the current account approval", () => {
    expect(hasParentPermission(youth())).toBe(true);
    expect(hasParentPermission(youth({ approvedAt: new Date("2027-01-03") }))).toBe(false);
  });
});

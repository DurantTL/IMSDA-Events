import { beforeEach, describe, expect, it, vi } from "vitest";

/** Synthetic people only. */
const mocks = vi.hoisted(() => ({ person: vi.fn(), remembered: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    person: { findUnique: mocks.person },
    backgroundCheckRememberedMatch: { findMany: mocks.remembered },
  }),
}));

import { screeningStandingForPerson } from "@/modules/background-checks/repository";

const NOW = new Date("2027-01-15T18:00:00Z");
const onFile = (matchedBy: string, expiresOn = "2028-01-01") => ({
  firstName: "Dana", lastName: "Reyes", normalizedEmail: null, attendeeAccountLinks: [],
  backgroundCheckMatch: { matchedBy, entry: { identityKey: "row-1", expiresOn, complianceStatus: null, issuesNote: null } },
});

beforeEach(() => {
  mocks.person.mockReset();
  mocks.remembered.mockReset();
  mocks.remembered.mockResolvedValue([]);
});

describe("a list row joined to a person by name alone", () => {
  it.each(["AUTO", "MANUAL", "IDENTITY"])("passes when the match is %s and no name-only memory marks it", async (matchedBy) => {
    mocks.person.mockResolvedValue(onFile(matchedBy));
    expect(await screeningStandingForPerson("p1", NOW)).toBe("PASS");
  });

  it("never passes, and can still fail", async () => {
    mocks.person.mockResolvedValue(onFile("NAME_ONLY"));
    expect(await screeningStandingForPerson("p1", NOW)).toBe("NO_RECORD");
    mocks.person.mockResolvedValue(onFile("NAME_ONLY", "2020-01-01"));
    expect(await screeningStandingForPerson("p1", NOW)).toBe("FAIL");
  });

  it("does not pass once relabelled on a later upload", async () => {
    mocks.person.mockResolvedValue(onFile("IDENTITY"));
    mocks.remembered.mockResolvedValue([{ identityKey: "row-1", personId: "p1", matchedName: "dana reyes" }]);
    expect(await screeningStandingForPerson("p1", NOW)).toBe("NO_RECORD");
  });
});

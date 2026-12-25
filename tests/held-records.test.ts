import { describe, expect, it, vi } from "vitest";

/** What a legal hold keeps among club records. Synthetic ids and names only. */

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({}) }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrNull: (value: string | null) => value }));

import { childNameMatches, heldPeopleFor, loadHeldRecords, rosterRowHolds, type HeldSignupCandidate } from "@/modules/legal-holds/held-records";

const people: Record<string, { firstName: string; lastName: string; anonymizedAt: Date | null }> = {
  "person-kept": { firstName: "Zoé", lastName: "Sample", anonymizedAt: null },
  "person-merged": { firstName: "Zo", lastName: "Sample", anonymizedAt: null },
  "person-other": { firstName: "Zoe", lastName: "Sample", anonymizedAt: null },
};

function client(holdIds: string[], counts = 0) {
  const count = { count: vi.fn(async () => counts) };
  return {
    $executeRaw: vi.fn(),
    healthSnapshotHold: { findMany: vi.fn(async () => holdIds.map((personId) => ({ scope: "PERSON", personId, eventId: null }))) },
    // "person-merged" is merged under "person-kept".
    personMerge: {
      findMany: vi.fn(async ({ where }: { where: { primaryPersonId?: { in: string[] }; secondaryPersonId?: { in: string[] } } }) => (
        where.primaryPersonId?.in.includes("person-kept") || where.secondaryPersonId?.in.includes("person-merged")
          ? [{ id: "merge-1", primaryPersonId: "person-kept", secondaryPersonId: "person-merged" }]
          : []
      )),
    },
    person: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => people[id]!)) },
    clubRosterMember: {
      findMany: vi.fn(async () => [{ organizationId: "club-1", sealedBirthDate: "2015-04-02" }]),
      findUnique: vi.fn(async () => ({ organizationId: "club-1", personId: "person-kept" })),
    },
    clubParentSubmission: { findMany: vi.fn(async () => []) },
    clubParentInvitation: { findMany: vi.fn(async () => []) },
    clubRosterGuardian: count,
    clubRosterParent: count,
    clubRosterMemberContact: count,
    clubMeetingAttendance: count,
    healthRecord: count,
  } as never;
}

const signup: HeldSignupCandidate = { childFirstName: "Robin", childLastName: "Example", organizationId: "club-2", sealedBirthDate: "2010-01-01", rosterMemberId: null };

describe("held records", () => {
  it("compares names without case or accents", () => {
    expect(childNameMatches({ childFirstName: "zoe", childLastName: "SAMPLE" }, people["person-kept"]!)).toBe(true);
  });

  it("covers the records merged with a held one, whichever of them the hold names", async () => {
    for (const holdId of ["person-kept", "person-merged"]) {
      const held = await loadHeldRecords(client([holdId]));
      expect([...held.personIds].sort()).toEqual(["person-kept", "person-merged"]);
      expect(heldPeopleFor(held, { ...signup, rosterMember: { personId: "person-kept" } })).toEqual([holdId]);
    }
  });

  it("names every held person a sign-up could be about", async () => {
    const held = await loadHeldRecords(client(["person-kept", "person-other"]));
    expect(heldPeopleFor(held, { ...signup, childFirstName: "Zoe", childLastName: "Sample" })).toEqual(["person-kept", "person-other"]);
    // Another first name, but the club and birth date of a held person's roster entry.
    expect(heldPeopleFor(held, { ...signup, organizationId: "club-1", sealedBirthDate: "2015-04-02" })).toEqual(["person-kept", "person-other"]);
    expect(heldPeopleFor(held, signup)).toEqual([]);
  });

  it("tells a held person with nothing to erase from one with held records", async () => {
    expect(await rosterRowHolds(client(["person-kept"]), "member-1")).toEqual({ personHeld: true, erasesHeldData: false });
    expect(await rosterRowHolds(client(["person-kept"], 1), "member-1")).toEqual({ personHeld: true, erasesHeldData: true });
    expect(await rosterRowHolds(client([], 1), "member-1")).toEqual({ personHeld: false, erasesHeldData: false });
  });
});

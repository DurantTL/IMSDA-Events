import { beforeEach, describe, expect, it, vi } from "vitest";

/** Club records removed by an anonymization and by the sign-up retention sweep. Synthetic ids and names only. */

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), writeAuditLog: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrNull: (value: string | null) => value, openBirthDate: (value: string) => value, sealBirthDate: (value: string) => value }));

import { erasePersonRecords, previewPersonRecords } from "@/modules/people/anonymization-records";
import { deleteExpiredParentSignups } from "@/modules/parent-signups/retention";
import { recordResultText } from "@/components/person-anonymization-text";

type Hold = { scope: "PERSON" | "EVENT"; personId: string | null; eventId: string | null };
let holds: Hold[] = [];
let registeredAtHeldEvent = 0;

const child = { childFirstName: "Avery", childLastName: "Sample" };
const onRoster = { organizationId: "club-1", sealedBirthDate: "2015-04-02", rosterMember: { personId: "person-1" }, ...child };
const linked = [{ id: "signup-a", eventId: "event-1", ...onRoster }, { id: "signup-b", eventId: "event-2", ...onRoster }];
const unlinked = [
  { id: "signup-c", eventId: "event-1", organizationId: "club-1", sealedBirthDate: "2015-04-02", ...child },
  { id: "signup-d", eventId: "event-1", organizationId: "club-1", sealedBirthDate: "2012-01-01", ...child },
  { id: "signup-e", eventId: "event-1", organizationId: "club-1", sealedBirthDate: "2015-04-02", childFirstName: "Robin", childLastName: "Sample" },
];
const count = (value: number) => ({ count: vi.fn(async () => value), deleteMany: vi.fn(async () => ({ count: value })) });
const tx = {
  $executeRaw: vi.fn(),
  healthSnapshotHold: { findMany: vi.fn(async () => holds) },
  personMerge: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  person: {
    findUnique: vi.fn(async () => ({ firstName: "Avery", lastName: "Sample", anonymizedAt: null })),
    findMany: vi.fn(async () => [{ firstName: "Avery", lastName: "Sample", anonymizedAt: null }]),
  },
  clubRosterMember: { findMany: vi.fn(async () => [{ id: "member-1", organizationId: "club-1", sealedBirthDate: "2015-04-02" }]) },
  registrationAttendee: { count: vi.fn(async () => registeredAtHeldEvent) },
  clubParentSubmission: {
    findMany: vi.fn(async (args: { where: { rosterMemberId?: unknown; keptForPersonIds?: unknown } }) => (
      args.where.keptForPersonIds ? [] : args.where.rosterMemberId === null ? unlinked : linked
    )),
    deleteMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => ({ count: args.where.id.in.length })),
    updateMany: vi.fn(),
  },
  clubParentInvitation: { findMany: vi.fn(async () => [{ id: "invite-a", eventId: "event-1" }]), deleteMany: vi.fn() },
  clubRosterGuardian: count(2),
  clubRosterParent: count(1),
  clubRosterMemberContact: count(1),
  healthRecord: count(1),
  healthRecordLink: { count: vi.fn(async () => 1), updateMany: vi.fn() },
};
const client = tx as never;

beforeEach(() => {
  vi.clearAllMocks();
  holds = [];
  registeredAtHeldEvent = 0;
});

describe("club records on anonymization", () => {
  it("removes sign-ups, including a matching one not linked to the roster, contacts, the health record and open links", async () => {
    const summary = await erasePersonRecords(client, "person-1", new Date("2026-12-24T00:00:00Z"));
    expect(summary).toEqual({
      removed: { parentSignups: 3, parentInvitations: 1, contacts: 4, healthRecords: 1 },
      kept: { parentSignups: 0, parentInvitations: 0, contacts: 0, healthRecords: 0 },
      healthLinks: 1,
    });
    expect(tx.clubParentSubmission.deleteMany.mock.calls[0]![0].where.id).toEqual({ in: ["signup-a", "signup-b", "signup-c"] });
    expect(tx.clubRosterGuardian.deleteMany).toHaveBeenCalledWith({ where: { rosterMemberId: "member-1" } });
    expect(tx.healthRecord.deleteMany).toHaveBeenCalledTimes(1);
    expect(tx.healthRecordLink.updateMany).toHaveBeenCalledTimes(1);
  });

  it("keeps a sign-up that could be about another held person with the same name", async () => {
    holds = [{ scope: "PERSON", personId: "person-2", eventId: null }];
    const summary = await erasePersonRecords(client, "person-1", new Date());
    expect(summary.removed.parentSignups).toBe(0);
    expect(tx.clubParentSubmission.updateMany).toHaveBeenCalledWith({ where: { id: "signup-c" }, data: { keptForPersonIds: ["person-2"] } });
    expect(tx.clubParentSubmission.deleteMany).not.toHaveBeenCalled();
  });

  it("changes nothing while a sign-up is being decided", async () => {
    const now = new Date("2026-12-24T12:00:00Z");
    tx.clubParentSubmission.findMany.mockImplementationOnce(async () => [{ ...linked[0]!, decidingAt: now }]);
    await expect(erasePersonRecords(client, "person-1", now)).rejects.toThrow("Try again in a few minutes.");
    expect(tx.clubParentSubmission.deleteMany).not.toHaveBeenCalled();
    expect(tx.healthRecord.deleteMany).not.toHaveBeenCalled();
  });

  it("keeps everything under a hold on the person, and only turns the open link off", async () => {
    holds = [{ scope: "PERSON", personId: "person-1", eventId: null }];
    const summary = await erasePersonRecords(client, "person-1", new Date());
    expect(summary.removed).toEqual({ parentSignups: 0, parentInvitations: 0, contacts: 0, healthRecords: 0 });
    expect(summary.kept).toEqual({ parentSignups: 5, parentInvitations: 1, contacts: 4, healthRecords: 1 });
    expect(tx.clubParentSubmission.deleteMany).not.toHaveBeenCalled();
    // The matching sign-up is linked, and every one that could be theirs records the hold.
    expect(tx.clubParentSubmission.updateMany).toHaveBeenCalledWith({ where: { id: "signup-c" }, data: { rosterMemberId: "member-1" } });
    // Including one with another first name but the same club and birth date.
    for (const id of ["signup-a", "signup-b", "signup-c", "signup-d", "signup-e"]) {
      expect(tx.clubParentSubmission.updateMany).toHaveBeenCalledWith({ where: { id }, data: { keptForPersonIds: ["person-1"] } });
    }
    expect(tx.clubRosterGuardian.deleteMany).not.toHaveBeenCalled();
    expect(tx.healthRecord.deleteMany).not.toHaveBeenCalled();
    expect(tx.healthRecordLink.updateMany).toHaveBeenCalledTimes(1);
  });

  it("keeps a held event's sign-ups, and the contacts and health record of someone registered for it", async () => {
    holds = [{ scope: "EVENT", personId: null, eventId: "event-1" }];
    registeredAtHeldEvent = 1;
    const summary = await previewPersonRecords(client, "person-1");
    expect(summary.removed).toEqual({ parentSignups: 1, parentInvitations: 0, contacts: 0, healthRecords: 0 });
    expect(summary.kept).toEqual({ parentSignups: 2, parentInvitations: 1, contacts: 4, healthRecords: 1 });
    expect(tx.clubParentSubmission.deleteMany).not.toHaveBeenCalled();
  });

  it("says in words what was removed and kept", () => {
    expect(recordResultText({
      removed: { parentSignups: 1, parentInvitations: 0, contacts: 0, healthRecords: 0 },
      kept: { parentSignups: 2, parentInvitations: 0, contacts: 0, healthRecords: 1 },
      healthLinks: 0,
    })).toBe("Removed 1 club record. Kept on a legal hold: Parent sign-ups: 2; Health records: 1.");
  });
});

describe("parent sign-up retention", () => {
  const event = { findMany: vi.fn(async () => [{ id: "event-1" }, { id: "event-held" }]) };
  const clubParentSubmission = {
    findMany: vi.fn<(args: unknown) => Promise<Array<{ id: string; eventId: string }>>>(async () => [{ id: "s1", eventId: "event-1" }, { id: "s2", eventId: "event-1" }]),
    deleteMany: vi.fn(async () => ({ count: 2 })),
  };
  const retentionTx = { ...tx, event, clubParentSubmission };
  beforeEach(() => mocks.getPrisma.mockReturnValue({ $transaction: (run: (client: unknown) => unknown) => run(retentionTx) }));

  it("deletes declined sign-ups, never waiting ones, 90 days after the event, leaving a held event, and audits counts", async () => {
    holds = [{ scope: "EVENT", personId: null, eventId: "event-held" }];
    const now = new Date("2026-12-24T12:00:00Z");
    expect(await deleteExpiredParentSignups(now)).toEqual({ deleted: 2, events: 1 });
    expect(event.findMany).toHaveBeenCalledWith({ where: { endsAt: { lt: new Date("2026-09-25T12:00:00Z") } }, select: { id: true } });
    const where = JSON.stringify(clubParentSubmission.findMany.mock.calls[0]![0]);
    expect(where).toContain('"DECLINED"');
    expect(where).not.toContain('"PENDING"');
    expect(where).toContain('"firstApprovedAt":null');
    expect(where).toContain('"staffOverrideReason":{"not":""}');
    expect(where).toContain('"decidingAt":{"lt"');
    expect(where).toContain('"eventId":{"in":["event-1"]}');
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "PARENT_SIGNUPS_EXPIRED", metadata: { count: 2 } }), retentionTx);
  });

  it("writes nothing when there is nothing left to delete", async () => {
    clubParentSubmission.findMany.mockResolvedValueOnce([]);
    expect(await deleteExpiredParentSignups(new Date())).toEqual({ deleted: 0, events: 0 });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

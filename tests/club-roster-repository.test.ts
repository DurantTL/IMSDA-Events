import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), writeAuditLog: vi.fn(), getServerEnv: vi.fn(), removePhoto: vi.fn(async () => undefined) }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: mocks.getServerEnv }));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/profile-photos/member-photos", () => ({ removeRosterMemberPhotoQuietly: mocks.removePhoto }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { resetDataKeyringForTests, setDataKeyStateForTests } from "@/lib/data-key/keyring";
import { DataKeyUnavailableError, openSecret } from "@/lib/secret-box";
import {
  addRosterMember,
  listRoster,
  removeRosterMember,
  revealRosterBirthDates,
  rosterAgesOn,
  updateRosterMember,
} from "@/modules/club-rosters/repository";

type Row = Record<string, unknown> & { id: string };

const now = new Date("2026-10-01T15:00:00Z");
const actor = { accountId: "director-1" };
const youth = {
  firstName: "Test",
  lastName: "Youth",
  birthDate: "2014-12-06",
  attendeeType: "YOUTH" as const,
  role: "Pathfinder",
  classLevel: null,
  gender: "FEMALE" as const,
};

function fakeDatabase() {
  let sequence = 0;
  const db = { classAttendees: [] as Row[], classPick: null as { registrationAttendeeId: string } | null, requestedCountKeys: [] as string[], guardians: [] as Row[], parents: [] as Row[], contacts: [] as Row[], people: [] as Row[], members: [] as Row[], otherReferences: new Set<string>(), guardianReferences: new Set<string>(), snapshotReferences: new Set<string>(), mergeReferences: new Set<string>(), anonymizedReferences: new Set<string>(), honorEntries: [] as Row[], needs: [] as Row[], blankedTransferWhere: [] as unknown[], classCompletions: [] as Row[], attendanceErased: [] as string[], calls: [] as string[], unitClears: [] as unknown[], transferBlanks: [] as unknown[], tltProfilesErased: [] as string[], masterGuideErased: [] as Row[], holds: [] as Row[] };
  const matches = (row: Row, where: Record<string, unknown> = {}) => Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (value && typeof value === "object" && "not" in value) return row[key] !== (value as { not: unknown }).not;
    return row[key] === value;
  });
  const withPerson = (member: Row) => ({
    ...member,
    updatedAt: now,
    person: member.personId ? db.people.find((person) => person.id === member.personId) ?? null : null,
  });
  const client = {
    // No youth account in these fixtures.
    clubQuizShare: { deleteMany: async () => ({ count: 0 }) },
    trainingCourseLink: { deleteMany: async () => ({ count: 0 }) }, trainingCourseCompletion: { deleteMany: async () => ({ count: 0 }) },
    youthAccount: { findUnique: async () => null, findMany: async () => [], updateMany: async () => ({ count: 0 }) },
    $executeRaw: async (sql: TemplateStringsArray) => { db.calls.push(String(sql[0]).includes("HealthSnapshotHold") ? "hold-lock" : "lock"); return 0; },
    $queryRaw: async () => { db.calls.push("person-row-lock"); return []; },
    $executeRawUnsafe: async () => 0,
    healthSnapshotHold: { findMany: async () => db.holds },
    personMerge: { findFirst: async () => null, findMany: async () => [] },
    person: {
      findMany: async () => db.people,
      create: async ({ data }: { data: Row }) => { const row = { ...data, id: `person-${++sequence}` }; db.people.push(row); return row; },
      update: async ({ where, data }: { where: Row; data: Row }) => Object.assign(db.people.find((person) => person.id === where.id)!, data),
      delete: async ({ where }: { where: Row }) => { db.people = db.people.filter((person) => person.id !== where.id); },
      findUnique: async ({ where, select }: { where: Row; select?: { _count?: { select?: Record<string, boolean> } } }) => {
        const person = db.people.find((row) => row.id === where.id);
        if (!person) return null;
        const referenced = db.otherReferences.has(person.id) ? 1 : 0;
        // Declared guardian authority (#131) points at the Person with `onDelete: Restrict`; the count only exists if the
        // removal asked for it, so a missing relation in the guard shows up as the person being deleted anyway.
        const guardian = db.guardianReferences.has(person.id) ? 1 : 0;
        const requested = select?._count?.select ?? {};
        db.requestedCountKeys.push(...Object.keys(requested));
        const guardianCounts = Object.fromEntries(
          ["guardianAuthoritiesAsMinor", "guardianAuthoritiesAsAdult", "guardianAuthoritiesDeclared", "guardianConflictsAsMinor", "guardianConflictsAsAdult"]
            .filter((key) => requested[key]).map((key) => [key, guardian]),
        );
        const mergeCounts = Object.fromEntries(
          ["mergesAsPrimary", "mergesAsSecondary"].filter((key) => requested[key]).map((key) => [key, db.mergeReferences.has(person.id) ? 1 : 0]),
        );
        return {
          anonymizedAt: person.anonymizedAt ?? null,
          _count: {
            ...mergeCounts,
            householdMembers: 0, heldRegistrations: 0, registrationEvents: referenced, externalIdentities: 0,
            notes: 0, attendeeAccountLinks: 0, userLinks: 0, healthSnapshots: db.snapshotReferences.has(person.id) ? 1 : 0,
            memberClassCompletions: db.classCompletions.filter((row) => row.personId === person.id).length,
            clubRosterMemberships: db.members.filter((member) => member.personId === person.id).length,
            ...guardianCounts,
          },
        };
      },
    },
    networkingReport: { count: async () => 0 },
    personAnonymization: { count: async ({ where }: { where: { personId: string } }) => (db.anonymizedReferences.has(where.personId) ? 1 : 0) },
    // Transfer records (#489) are blanked, never counted, when a person is erased.
    memberTransfer: {
      findMany: async ({ where }: { where: { status?: unknown } }) => { if (where.status) db.blankedTransferWhere.push({ status: where.status }); return [{ id: "transfer-1" }]; },
      updateMany: async (args: unknown) => { db.transferBlanks.push(args); return { count: 1 }; },
    },
    memberTransferEvent: {
      updateMany: async (args: unknown) => { db.transferBlanks.push(args); return { count: 1 }; },
    },
    memberTransferRegistrationMove: {
      updateMany: async (args: unknown) => { db.transferBlanks.push(args); return { count: 0 }; },
    },
    clubRosterGuardian: { count: async () => 0,
      findMany: async ({ where }: { where: { rosterMemberId: string } }) => db.guardians.filter((row) => row.rosterMemberId === where.rosterMemberId),
      upsert: async ({ where, create, update }: { where: { rosterMemberId_position: { rosterMemberId: string; position: number } }; create: Row; update: Row }) => {
        const key = where.rosterMemberId_position;
        const found = db.guardians.find((row) => row.rosterMemberId === key.rosterMemberId && row.position === key.position);
        if (found) return Object.assign(found, update);
        const row = { ...create, id: `guardian-${++sequence}` };
        db.guardians.push(row);
        return row;
      },
      deleteMany: async ({ where }: { where: { rosterMemberId: string; position?: { in: number[] } } }) => {
        const before = db.guardians.length;
        db.guardians = db.guardians.filter((row) => !(row.rosterMemberId === where.rosterMemberId
          && (where.position === undefined || where.position.in.includes(row.position as number))));
        return { count: before - db.guardians.length };
      },
    },
    clubParentSubmission: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    clubParentInvitation: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    clubRosterParent: { count: async () => 0,
      findMany: async ({ where }: { where: { rosterMemberId: string } }) => db.parents.filter((row) => row.rosterMemberId === where.rosterMemberId),
      upsert: async ({ where, create, update }: { where: { rosterMemberId_position: { rosterMemberId: string; position: number } }; create: Row; update: Row }) => {
        const key = where.rosterMemberId_position;
        const found = db.parents.find((row) => row.rosterMemberId === key.rosterMemberId && row.position === key.position);
        if (found) return Object.assign(found, update);
        const row = { ...create, id: `parent-${++sequence}` };
        db.parents.push(row);
        return row;
      },
      deleteMany: async ({ where }: { where: { rosterMemberId: string; position?: { in: number[] } } }) => {
        const before = db.parents.length;
        db.parents = db.parents.filter((row) => !(row.rosterMemberId === where.rosterMemberId
          && (where.position === undefined || where.position.in.includes(row.position as number))));
        return { count: before - db.parents.length };
      },
    },
    clubRosterMemberContact: { count: async () => 0,
      findUnique: async ({ where }: { where: { rosterMemberId: string } }) => db.contacts.find((row) => row.rosterMemberId === where.rosterMemberId) ?? null,
      upsert: async ({ where, create, update }: { where: { rosterMemberId: string }; create: Row; update: Row }) => {
        const found = db.contacts.find((row) => row.rosterMemberId === where.rosterMemberId);
        if (found) return Object.assign(found, update);
        const row = { ...create, id: `contact-${++sequence}` };
        db.contacts.push(row);
        return row;
      },
      deleteMany: async ({ where }: { where: { rosterMemberId: string } }) => {
        const before = db.contacts.length;
        db.contacts = db.contacts.filter((row) => row.rosterMemberId !== where.rosterMemberId);
        return { count: before - db.contacts.length };
      },
    },
    organization: { findUnique: async () => ({ clubKind: "PATHFINDER" }) },
    healthRecord: { count: async () => 0, deleteMany: async () => ({ count: 0 }) },
    healthRecordLink: { updateMany: async () => ({ count: 0 }) },
    clubMeetingAttendance: { count: async () => 0,
      deleteMany: async ({ where }: { where: { rosterMemberId: string } }) => { db.attendanceErased.push(where.rosterMemberId); return { count: 1 }; },
    },
    memberClassCompletion: {
      deleteMany: async ({ where }: { where: Row }) => {
        db.calls.push("erase-completions");
        const before = db.classCompletions.length;
        db.classCompletions = db.classCompletions.filter((row) => !(row.organizationId === where.organizationId && row.personId === where.personId));
        return { count: before - db.classCompletions.length };
      },
    },
    clubOrderNeed: {
      count: async ({ where }: { where: Row }) => db.needs.filter((need) => matches(need, where)).length,
      deleteMany: async ({ where }: { where: Row }) => {
        const before = db.needs.length;
        db.needs = db.needs.filter((need) => !(need.organizationId === where.organizationId && need.personId === where.personId && need.status === where.status));
        return { count: before - db.needs.length };
      },
    },
    memberHonorEntry: {
      deleteMany: async ({ where }: { where: { personId: string } }) => {
        const before = db.honorEntries.length;
        db.honorEntries = db.honorEntries.filter((entry) => entry.personId !== where.personId);
        return { count: before - db.honorEntries.length };
      },
    },
    // Class picks a member holds; none unless a test sets them.
    registrationAttendee: { findMany: async () => db.classAttendees },
    honorEnrollment: { findFirst: async () => db.classPick },
    honorClassWaitlistEntry: { findFirst: async () => null },
    clubUnit: { updateMany: async (args: unknown) => { db.unitClears.push(args); return { count: 0 }; } },
    clubRosterMember: {
      create: async ({ data }: { data: Row }) => { const row = { status: "ACTIVE", ...data, id: `member-${++sequence}` }; db.members.push(row); return row; },
      update: async ({ where, data }: { where: Row; data: Row }) => { db.calls.push("erase-row"); return Object.assign(db.members.find((member) => member.id === where.id)!, data); },
      findUnique: async ({ where }: { where: Row }) => db.members.find((member) => member.id === where.id) ?? null,
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        db.calls.push("find-member");
        const member = db.members.find((row) => matches(row, where));
        return member ? withPerson(member) : null;
      },
      findMany: async ({ where }: { where: Record<string, unknown> }) => db.members.filter((row) => matches(row, where)).map(withPerson),
      count: async ({ where }: { where: Record<string, unknown> }) => db.members.filter((row) => matches(row, where)).length,
    },
    tltProfile: {
      deleteMany: async ({ where }: { where: { personId: string } }) => { db.tltProfilesErased.push(where.personId); return { count: 1 }; },
    },
    honorInstructor: {
      updateMany: async () => ({ count: 0 }),
    },
    masterGuideCandidate: {
      deleteMany: async ({ where }: { where: Row }) => { db.masterGuideErased.push(where); return { count: 1 }; },
    },
  };
  mocks.getPrisma.mockReturnValue({ ...client, $transaction: async (work: (tx: typeof client) => unknown) => work(client) });
  return db;
}

let db: ReturnType<typeof fakeDatabase>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerEnv.mockReturnValue({ SECRET_ENCRYPTION_KEY: "a-secret-encryption-key-of-adequate-length" });
  mocks.writeAuditLog.mockResolvedValue({});
  db = fakeDatabase();
});

describe("club roster storage", () => {
  it("stores the birth date only as ciphertext under its own key", async () => {
    await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const stored = db.members[0];
    expect(stored.sealedBirthDate).toEqual(expect.any(String));
    expect(JSON.stringify(stored)).not.toContain("2014-12-06");
    expect(openSecret(stored.sealedBirthDate as string, "club-roster:birth-date")).toBe("2014-12-06");
    expect(() => openSecret(stored.sealedBirthDate as string, "attendee-mfa")).toThrow();
  });

  it("keeps names and birth dates out of every audit entry", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    await updateRosterMember("club-1", id, { birthDate: "2014-12-07", firstName: "Renamed" }, actor, now);
    await revealRosterBirthDates("club-1", "2026-27", actor);
    await removeRosterMember("club-1", id, actor, now);
    const entries = JSON.stringify(mocks.writeAuditLog.mock.calls.map(([entry]) => entry));
    for (const secret of ["Test", "Youth", "Renamed", "2014-12-06", "2014-12-07"]) expect(entries).not.toContain(secret);
    expect(mocks.writeAuditLog.mock.calls.map(([entry]) => entry.action)).toEqual([
      "CLUB_ROSTER_MEMBER_ADDED",
      "CLUB_ROSTER_MEMBER_UPDATED",
      "CLUB_ROSTER_BIRTH_DATES_REVEALED",
      "CLUB_ROSTER_MEMBER_REMOVED",
    ]);
  });

  it("deletes a stored profile photo after an edit that leaves the person not an adult row (#1640), and keeps it otherwise", async () => {
    const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, attendeeType: "ADULT", birthDate: "1985-03-04" }, actor, { now });
    mocks.removePhoto.mockClear();
    await updateRosterMember("club-1", memberId, { attendeeType: "STAFF" }, actor, now);
    await updateRosterMember("club-1", memberId, { birthDate: "1990-01-01" }, actor, now);
    expect(mocks.removePhoto).not.toHaveBeenCalled();
    await updateRosterMember("club-1", memberId, { birthDate: "2012-01-01" }, actor, now);
    expect(mocks.removePhoto).toHaveBeenCalledWith(memberId, "no longer an adult row");
    mocks.removePhoto.mockClear();
    await updateRosterMember("club-1", memberId, { attendeeType: "YOUTH", birthDate: "2012-01-01" }, actor, now);
    expect(mocks.removePhoto).toHaveBeenCalledTimes(1);
  });

  describe("a type change while classes are held", () => {
    const holdClasses = () => {
      db.classAttendees = [{ id: "attendee-1", registrationId: "registration-1", registration: { event: { name: "Honors Weekend", timezone: "America/Chicago", endsAt: new Date(now.getTime() + 30 * 86_400_000) }, location: null } }];
      db.classPick = { registrationAttendeeId: "attendee-1" };
    };

    it("refuses a change that stops class seat use, and writes nothing", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
      holdClasses();
      const member = { ...db.members[0] };
      const names = db.people.map((person) => ({ ...person }));
      mocks.writeAuditLog.mockClear();
      await expect(updateRosterMember("club-1", memberId, { attendeeType: "STAFF", firstName: "Renamed" }, actor, now))
        .rejects.toMatchObject({ code: "CLASS_PLACES_HELD", message: expect.stringContaining("Honors Weekend") });
      expect(db.members[0]).toEqual(member);
      expect(db.people).toEqual(names);
      expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    });

    it("allows staff to adult, the same type sent again, and the change once the classes are gone", async () => {
      const { memberId: staff } = await addRosterMember("club-1", "2026-27", { ...youth, attendeeType: "STAFF" }, actor, { now });
      holdClasses();
      await updateRosterMember("club-1", staff, { attendeeType: "ADULT" }, actor, now);
      expect(db.members[0]).toMatchObject({ attendeeType: "ADULT" });

      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Sam" }, actor, { now });
      await updateRosterMember("club-1", memberId, { attendeeType: "YOUTH", firstName: "Samuel" }, actor, now);
      expect(db.people.map((person) => person.firstName)).toContain("Samuel");

      db.classPick = null;
      await updateRosterMember("club-1", memberId, { attendeeType: "STAFF" }, actor, now);
      expect(db.members[1]).toMatchObject({ attendeeType: "STAFF" });
    });
  });

  describe("guardian contacts (#510)", () => {
    const first = { name: "Synthetic Guardian One", relationship: "Mother", email: "guardian.one@example.test", phone: "(555) 010-0101" };
    const second = { name: "Synthetic Guardian Two", relationship: "Uncle", email: "", phone: "555-010-0202" };
    const blank = { name: "", relationship: "", email: "", phone: "" };
    const onFile = (id: string) => db.guardians.filter((row) => row.rosterMemberId === id).map((row) => ({ position: row.position, name: row.name }));

    it("keeps up to two guardians under positions 1 and 2 when a member is added", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first, second] }, actor, { now });
      expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }, { position: 2, name: second.name }]);
      expect(db.guardians[0]).toMatchObject({ relationship: "Mother", email: first.email, phone: first.phone });
    });

    it("leaves guardians alone when an edit does not send them", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first] }, actor, { now });
      await updateRosterMember("club-1", memberId, { role: "TLT" }, actor, now);
      expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }]);
    });

    it("replaces the whole set on an edit: a blank or missing slot removes that guardian", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first, second] }, actor, { now });
      await updateRosterMember("club-1", memberId, { guardians: [{ ...first, name: "Renamed Guardian" }, blank] }, actor, now);
      expect(onFile(memberId)).toEqual([{ position: 1, name: "Renamed Guardian" }]);
      await updateRosterMember("club-1", memberId, { guardians: [] }, actor, now);
      expect(onFile(memberId)).toEqual([]);
    });

    it("keeps emergency contacts for every member, adult or minor, on add and on edit (#510)", async () => {
      const adult = { ...youth, attendeeType: "ADULT" as const, role: "", birthDate: "1985-03-04" };
      const staff = { ...adult, attendeeType: "STAFF" as const, firstName: "Staffer" };
      const grown = { ...youth, birthDate: "2008-10-01", firstName: "Grown" };
      const added = [];
      for (const input of [adult, staff, grown, youth]) {
        added.push(await addRosterMember("club-1", "2026-27", { ...input, firstName: `${input.firstName}X`, guardians: [first, second] }, actor, { now }));
      }
      for (const { memberId } of added) expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }, { position: 2, name: second.name }]);
      // An adult's contact can be edited and cleared like anyone's.
      const adultId = added[0]!.memberId;
      await updateRosterMember("club-1", adultId, { guardians: [{ ...first, name: "Renamed Adult Contact" }, blank] }, actor, now);
      expect(onFile(adultId)).toEqual([{ position: 1, name: "Renamed Adult Contact" }]);
      // Changing the type or the birth date never drops a stored contact.
      await updateRosterMember("club-1", adultId, { attendeeType: "STAFF", birthDate: "1990-01-01" }, actor, now);
      expect(onFile(adultId)).toEqual([{ position: 1, name: "Renamed Adult Contact" }]);
      await updateRosterMember("club-1", adultId, { guardians: [] }, actor, now);
      expect(onFile(adultId)).toEqual([]);
    });

    it("lets a saved guardian phone through unchanged, but not a new bad one, per slot (#855)", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first, second] }, actor, { now });
      // Both slots resent as stored (invalid by today's rules): the edit goes through.
      await expect(updateRosterMember("club-1", memberId, { guardians: [{ ...first, name: "Renamed" }, second] }, actor, now)).resolves.toBeDefined();
      // The same text typed into the other slot is a change there.
      await expect(updateRosterMember("club-1", memberId, { guardians: [first, { ...second, phone: first.phone }] }, actor, now))
        .rejects.toMatchObject({ code: "GUARDIAN_PHONE_INVALID" });
      // A corrected phone is accepted and a new bad one is not.
      await expect(updateRosterMember("club-1", memberId, { guardians: [{ ...first, phone: "515-555-0134" }, second] }, actor, now)).resolves.toBeDefined();
      await expect(updateRosterMember("club-1", memberId, { guardians: [{ ...first, phone: "call me" }, second] }, actor, now))
        .rejects.toMatchObject({ code: "GUARDIAN_PHONE_INVALID" });
    });

    it("lets a saved guardian email through unchanged, but not a new bad one, per slot (#1193)", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [{ ...first, phone: "515-555-0134" }] }, actor, { now });
      // An email saved under the old pattern, which the shared check refuses today.
      const legacyEmail = "legacy..mail@example.test";
      db.guardians.find((row) => row.rosterMemberId === memberId && row.position === 1)!.email = legacyEmail;
      const slot1 = { ...first, phone: "515-555-0134", email: legacyEmail };
      // Another change to the member, and the guardian resent as stored: it goes through.
      await expect(updateRosterMember("club-1", memberId, { role: "TLT", guardians: [slot1] }, actor, now)).resolves.toBeDefined();
      // The same text in the other slot is a new value there; so is a different bad one.
      for (const guardians of [[slot1, { ...second, phone: "", email: legacyEmail }], [{ ...slot1, email: "not an email" }]]) {
        const error = await updateRosterMember("club-1", memberId, { guardians }, actor, now).catch((caught: unknown) => caught);
        expect(error).toMatchObject({ code: "GUARDIAN_EMAIL_INVALID" });
        expect(JSON.stringify(error)).not.toContain("not an email");
        expect((error as Error).message).not.toContain(legacyEmail);
      }
    });

    describe("parent or guardian contacts (#2058)", () => {
      const parentOnFile = (id: string) => db.parents.filter((row) => row.rosterMemberId === id).map((row) => ({ position: row.position, name: row.name }));
      const mother = { name: "Synthetic Parent One", relationship: "Mother", email: "parent.one@example.test", phone: "(515) 555-0100" };
      const father = { name: "Synthetic Parent Two", relationship: "Father", email: "", phone: "515-555-0134" };

      it("stores them apart from emergency contacts, and audits counts only", async () => {
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, parents: [mother, father], guardians: [first] }, actor, { now });
        expect(parentOnFile(memberId)).toEqual([{ position: 1, name: mother.name }, { position: 2, name: father.name }]);
        expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }]);
        const added = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_ADDED");
        expect(added.metadata).toMatchObject({ parentsStored: 2, guardiansStored: 1 });
        expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain("parent.one@example.test");
      });

      it("leaves them alone when an edit does not send them, replaces the set when it does, and clears with an empty one", async () => {
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, parents: [mother, father] }, actor, { now });
        await updateRosterMember("club-1", memberId, { role: "TLT" }, actor, now);
        expect(parentOnFile(memberId)).toHaveLength(2);
        await updateRosterMember("club-1", memberId, { parents: [{ ...mother, name: "Renamed Parent" }] }, actor, now);
        expect(parentOnFile(memberId)).toEqual([{ position: 1, name: "Renamed Parent" }]);
        await updateRosterMember("club-1", memberId, { parents: [] }, actor, now);
        expect(parentOnFile(memberId)).toEqual([]);
        const updates = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).filter((entry) => entry.action === "CLUB_ROSTER_MEMBER_UPDATED");
        expect(updates.at(-1).metadata).toMatchObject({ parentsStored: 0, parentsCleared: 1 });
      });

      it("checks a changed email or phone slot by slot, but lets a saved one through", async () => {
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, parents: [{ ...mother, phone: "515-555-0134" }] }, actor, { now });
        const legacy = "legacy..mail@example.test";
        db.parents.find((row) => row.rosterMemberId === memberId && row.position === 1)!.email = legacy;
        const slot1 = { ...mother, phone: "515-555-0134", email: legacy };
        await expect(updateRosterMember("club-1", memberId, { role: "TLT", parents: [slot1] }, actor, now)).resolves.toBeDefined();
        await expect(updateRosterMember("club-1", memberId, { parents: [{ ...slot1, email: "not an email" }] }, actor, now)).rejects.toMatchObject({ code: "PARENT_EMAIL_INVALID" });
        await expect(updateRosterMember("club-1", memberId, { parents: [slot1, { ...father, phone: "call me" }] }, actor, now)).rejects.toMatchObject({ code: "PARENT_PHONE_INVALID" });
      });

      it("deletes them with the member, and only that member's", async () => {
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, parents: [mother, father] }, actor, { now });
        const { memberId: other } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Other", parents: [mother] }, actor, { now });
        await removeRosterMember("club-1", memberId, actor, now);
        expect(parentOnFile(memberId)).toEqual([]);
        expect(parentOnFile(other)).toHaveLength(1);
        const removed = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
        expect(removed.metadata).toMatchObject({ parentsErased: 2 });
      });

      it("refuses writes on a past year's row, and on next year only parents and emergency contacts may change", async () => {
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, parents: [mother] }, actor, { now });
        db.members.find((row) => row.id === memberId)!.clubYear = "2025-26";
        await expect(updateRosterMember("club-1", memberId, { parents: [father] }, actor, now)).rejects.toMatchObject({ code: "GUARDIANS_PRIOR_YEAR" });
        expect(parentOnFile(memberId)).toEqual([{ position: 1, name: mother.name }]);
        const august = new Date("2026-08-15T15:00:00Z");
        db.members.find((row) => row.id === memberId)!.clubYear = "2026-27";
        await expect(updateRosterMember("club-1", memberId, { parents: [{ ...mother, name: "Next Year Parent" }] }, actor, august)).resolves.toBeDefined();
        expect(parentOnFile(memberId)).toEqual([{ position: 1, name: "Next Year Parent" }]);
        await expect(updateRosterMember("club-1", memberId, { parents: [mother], role: "TLT" }, actor, august)).rejects.toMatchObject({ code: "ROSTER_YEAR_READ_ONLY" });
      });
    });

    describe("member contact details (#2060)", () => {
      const contact = { email: " Member@Example.test ", phone: "515-555-0134", addressLine1: " 100 Sample St ", addressLine2: "", city: "Des Moines", state: "ia", postalCode: "50309-1234" };
      const contactOnFile = (id: string) => db.contacts.find((row) => row.rosterMemberId === id);
      const updates = () => mocks.writeAuditLog.mock.calls.map(([entry]) => entry).filter((entry) => entry.action === "CLUB_ROSTER_MEMBER_UPDATED");

      it("stores them trimmed with the state in capitals, apart from the Person, and audits a count only", async () => {
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, contact }, actor, { now });
        expect(contactOnFile(memberId)).toMatchObject({ email: "Member@Example.test", phone: "(515) 555-0134", addressLine1: "100 Sample St", city: "Des Moines", state: "IA", postalCode: "50309-1234" });
        const added = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_ADDED");
        expect(added.metadata).toMatchObject({ contactStored: true });
        expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain("Sample St");
        expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain("Member@Example.test");
        expect(db.people.some((person) => "normalizedEmail" in person || "phone" in person)).toBe(false);
      });

      it("never stores a row with every field empty, and deletes the stored one when it is cleared", async () => {
        const blank = { email: "", phone: "", addressLine1: "", addressLine2: "", city: "", state: "", postalCode: "" };
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, contact: blank }, actor, { now });
        expect(contactOnFile(memberId)).toBeUndefined();
        await updateRosterMember("club-1", memberId, { contact }, actor, now);
        expect(contactOnFile(memberId)).toBeDefined();
        await updateRosterMember("club-1", memberId, { role: "TLT" }, actor, now);
        expect(contactOnFile(memberId)).toBeDefined();
        await updateRosterMember("club-1", memberId, { contact: { ...contact, city: "Ames" } }, actor, now);
        expect(contactOnFile(memberId)).toMatchObject({ city: "Ames" });
        await updateRosterMember("club-1", memberId, { contact: blank }, actor, now);
        expect(contactOnFile(memberId)).toBeUndefined();
        expect(updates().at(-1).metadata).toMatchObject({ contactStored: false, contactCleared: true });
      });

      it("saves nothing when the email, phone, state or ZIP is invalid, but lets a saved email or phone through", async () => {
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, contact }, actor, { now });
        const before = { ...contactOnFile(memberId)! };
        await expect(updateRosterMember("club-1", memberId, { contact: { ...contact, email: "not an email" } }, actor, now)).rejects.toMatchObject({ code: "CONTACT_EMAIL_INVALID" });
        await expect(updateRosterMember("club-1", memberId, { contact: { ...contact, phone: "call me" } }, actor, now)).rejects.toMatchObject({ code: "CONTACT_PHONE_INVALID" });
        await expect(updateRosterMember("club-1", memberId, { contact: { ...contact, state: "ZZ" } }, actor, now)).rejects.toMatchObject({ code: "CONTACT_STATE_INVALID" });
        await expect(updateRosterMember("club-1", memberId, { contact: { ...contact, postalCode: "5030" } }, actor, now)).rejects.toMatchObject({ code: "CONTACT_POSTAL_CODE_INVALID" });
        expect(contactOnFile(memberId)).toEqual(before);
        const legacy = "legacy..mail@example.test";
        contactOnFile(memberId)!.email = legacy;
        await expect(updateRosterMember("club-1", memberId, { contact: { ...contact, email: legacy, city: "Ames" } }, actor, now)).resolves.toBeDefined();
        expect(contactOnFile(memberId)).toMatchObject({ email: legacy, city: "Ames" });
      });

      it("deletes them with the member, and only that member's", async () => {
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, contact }, actor, { now });
        const { memberId: other } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Other", contact }, actor, { now });
        await removeRosterMember("club-1", memberId, actor, now);
        expect(contactOnFile(memberId)).toBeUndefined();
        expect(contactOnFile(other)).toBeDefined();
        const removed = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
        expect(removed.metadata).toMatchObject({ contactErased: true });
      });

      it("can be edited on next year's row alone, and not on a past year's", async () => {
        const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, contact }, actor, { now });
        db.members.find((row) => row.id === memberId)!.clubYear = "2025-26";
        await expect(updateRosterMember("club-1", memberId, { contact: { ...contact, city: "Ames" } }, actor, now)).rejects.toMatchObject({ code: "GUARDIANS_PRIOR_YEAR" });
        expect(contactOnFile(memberId)).toMatchObject({ city: "Des Moines" });
        const august = new Date("2026-08-15T15:00:00Z");
        db.members.find((row) => row.id === memberId)!.clubYear = "2026-27";
        await expect(updateRosterMember("club-1", memberId, { contact: { ...contact, city: "Ames" } }, actor, august)).resolves.toBeDefined();
        expect(contactOnFile(memberId)).toMatchObject({ city: "Ames" });
        await expect(updateRosterMember("club-1", memberId, { contact, role: "TLT" }, actor, august)).rejects.toMatchObject({ code: "ROSTER_YEAR_READ_ONLY" });
      });
    });

    it("deletes every guardian when the member is removed, and only that member's", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first, second] }, actor, { now });
      const { memberId: other } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Other", guardians: [first] }, actor, { now });
      await removeRosterMember("club-1", memberId, actor, now);
      expect(onFile(memberId)).toEqual([]);
      expect(onFile(other)).toHaveLength(1);
      const removedAudit = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
      expect(removedAudit.metadata).toMatchObject({ guardiansErased: 2 });
    });

    it("refuses guardian writes on a row from another club year, and writes nothing", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first] }, actor, { now });
      db.members.find((row) => row.id === memberId)!.clubYear = "2025-26";
      await expect(updateRosterMember("club-1", memberId, { guardians: [second] }, actor, now))
        .rejects.toMatchObject({ code: "GUARDIANS_PRIOR_YEAR" });
      await expect(updateRosterMember("club-1", memberId, { guardians: [] }, actor, now))
        .rejects.toMatchObject({ code: "GUARDIANS_PRIOR_YEAR" });
      expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }]);
      // A past year is history: no other edit works either (#959).
      await expect(updateRosterMember("club-1", memberId, { role: "TLT" }, actor, now)).rejects.toMatchObject({ code: "ROSTER_YEAR_READ_ONLY" });
      await expect(updateRosterMember("club-1", memberId, { status: "INACTIVE" }, actor, now)).rejects.toMatchObject({ code: "ROSTER_YEAR_READ_ONLY" });
    });

    it("lets a director add, edit and clear contacts on next year's row in August (#959)", async () => {
      const august = new Date("2026-08-15T15:00:00Z");
      // In August the current year is 2025-26, so 2026-27 is next year's roster.
      const secondOk = { ...second, phone: "515-555-0202" };
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first] }, actor, { now: august });
      await updateRosterMember("club-1", memberId, { guardians: [{ ...first, name: "Corrected Contact", phone: "515-555-0134" }, secondOk] }, actor, august);
      expect(onFile(memberId)).toEqual([{ position: 1, name: "Corrected Contact" }, { position: 2, name: second.name }]);
      await updateRosterMember("club-1", memberId, { guardians: [blank, blank] }, actor, august);
      expect(onFile(memberId)).toEqual([]);
      await updateRosterMember("club-1", memberId, { guardians: [{ ...first, phone: "(515) 555-0101" }] }, actor, august);
      expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }]);
      // A contacts-only edit needs no gender on file: it doesn't touch the person's details.
      db.members.find((row) => row.id === memberId)!.gender = null;
      await expect(updateRosterMember("club-1", memberId, { guardians: [secondOk] }, actor, august, { requireGender: true })).resolves.toBeDefined();
      // Audits carry field names and counts, never a contact value.
      const entries = mocks.writeAuditLog.mock.calls.map(([entry]) => entry);
      const text = JSON.stringify(entries);
      for (const value of [first.name, second.name, "Corrected Contact", first.phone, "515-555-0134"]) expect(text).not.toContain(value);
      expect(entries.filter((entry) => entry.action === "CLUB_ROSTER_MEMBER_UPDATED").at(-1)?.metadata)
        .toMatchObject({ fields: ["guardians"], guardiansStored: 1 });
    });

    it("refuses contacts mixed with other fields on a next-year row, and status alone, writing nothing (#959)", async () => {
      const august = new Date("2026-08-15T15:00:00Z");
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first] }, actor, { now: august });
      const before = JSON.stringify(db.members.find((row) => row.id === memberId));
      const auditsBefore = mocks.writeAuditLog.mock.calls.length;
      for (const input of [
        { guardians: [{ ...first, phone: "515-555-0134" }], firstName: "Changed" },
        { guardians: [blank, blank], birthDate: "2010-01-02", attendeeType: "ADULT" as const, status: "INACTIVE" as const },
        { status: "INACTIVE" as const },
        { birthDate: "2010-01-02" },
      ]) {
        await expect(updateRosterMember("club-1", memberId, input, actor, august)).rejects.toMatchObject({ code: "ROSTER_YEAR_READ_ONLY" });
      }
      expect(JSON.stringify(db.members.find((row) => row.id === memberId))).toBe(before);
      expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }]);
      expect(mocks.writeAuditLog.mock.calls.length).toBe(auditsBefore);
    });

    it("still requires a gender when contacts come with a details edit on the current year (#959)", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first] }, actor, { now });
      db.members.find((row) => row.id === memberId)!.gender = null;
      await expect(updateRosterMember("club-1", memberId, { guardians: [{ ...first, phone: "515-555-0134" }], firstName: "Changed" }, actor, now, { requireGender: true }))
        .rejects.toMatchObject({ code: "GENDER_REQUIRED" });
      expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }]);
    });

    it("still refuses contact edits on a past year's row in August, and on a year beyond next (#959)", async () => {
      const august = new Date("2026-08-15T15:00:00Z");
      const { memberId } = await addRosterMember("club-1", "2025-26", { ...youth, guardians: [first] }, actor, { now: august });
      db.members.find((row) => row.id === memberId)!.clubYear = "2024-25";
      await expect(updateRosterMember("club-1", memberId, { guardians: [second] }, actor, august)).rejects.toMatchObject({ code: "GUARDIANS_PRIOR_YEAR" });
      db.members.find((row) => row.id === memberId)!.clubYear = "2027-28";
      await expect(updateRosterMember("club-1", memberId, { guardians: [] }, actor, august)).rejects.toMatchObject({ code: "GUARDIANS_PRIOR_YEAR" });
      expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }]);
    });

    it("refuses another club's director on a next-year row: the row is not found, and nothing changes (#959)", async () => {
      const august = new Date("2026-08-15T15:00:00Z");
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first] }, actor, { now: august });
      await expect(updateRosterMember("club-2", memberId, { guardians: [second] }, actor, august)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
      expect(onFile(memberId)).toEqual([{ position: 1, name: first.name }]);
    });

    it("keeps guardian values out of every audit entry: field names and counts only", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, guardians: [first, second] }, actor, { now });
      await updateRosterMember("club-1", memberId, { guardians: [{ ...second, phone: "515-555-0202" }, blank] }, actor, now);
      await removeRosterMember("club-1", memberId, actor, now);
      const entries = mocks.writeAuditLog.mock.calls.map(([entry]) => entry);
      const text = JSON.stringify(entries);
      for (const value of [first.name, second.name, first.email, first.phone, second.phone, "Mother", "Uncle"]) expect(text).not.toContain(value);
      expect(entries.find((entry) => entry.action === "CLUB_ROSTER_MEMBER_ADDED").metadata).toMatchObject({ guardiansStored: 2 });
      expect(entries.find((entry) => entry.action === "CLUB_ROSTER_MEMBER_UPDATED").metadata).toMatchObject({ fields: ["guardians"], guardiansStored: 1, guardiansCleared: 1 });
    });
  });

  it("lists ages, never birth dates, and computes age on an event date on the server", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const [member] = await listRoster("club-1", "2026-27", now);
    expect(member).toMatchObject({ firstName: "Test", age: 11 });
    expect(JSON.stringify(member)).not.toContain("2014-12-06");
    expect((await rosterAgesOn("club-1", "2026-27", "2026-12-06")).get(id)).toBe(12);
  });

  it("refuses the same name and birth date twice on one roster, but not on another club's", async () => {
    await addRosterMember("club-1", "2026-27", youth, actor, { now });
    await expect(addRosterMember("club-1", "2026-27", { ...youth, firstName: " test " }, actor, { now }))
      .rejects.toMatchObject({ code: "DUPLICATE_MEMBER" });
    await addRosterMember("club-2", "2026-27", youth, actor, { now });
    expect(db.members).toHaveLength(2);
  });

  it("rejects impossible birth dates before writing", async () => {
    await expect(addRosterMember("club-1", "2026-27", { ...youth, birthDate: "2030-01-01" }, actor, { now }))
      .rejects.toMatchObject({ code: "BIRTH_DATE_INVALID" });
    expect(db.members).toHaveLength(0);
  });

  it("never reaches another club's roster row", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    await expect(updateRosterMember("club-2", id, { role: "Hijack" }, actor, now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(removeRosterMember("club-2", id, actor, now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(db.members[0]).toMatchObject({ role: "Pathfinder", status: "ACTIVE" });
  });

  it("defaults a blank role on edit by the type the person ends up with, never replacing a typed one (#424)", async () => {
    const { memberId: staffId } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Legacy", attendeeType: "STAFF", role: "" }, actor, { now });
    const { memberId: youthId } = await addRosterMember("club-1", "2026-27", { ...youth, role: "" }, actor, { now });
    const staff = () => db.members.find((member) => member.id === staffId)!;
    const kid = () => db.members.find((member) => member.id === youthId)!;

    // Editing a legacy staff member with an empty role keeps it empty.
    await updateRosterMember("club-1", staffId, { firstName: "Legacy", role: "", gender: "MALE" }, actor, now, { requireGender: true });
    expect(staff().role).toBe("");
    // A youth's blank role (type on file, or sent) becomes Pathfinder.
    await updateRosterMember("club-1", youthId, { role: "  " }, actor, now, { requireGender: true });
    expect(kid().role).toBe("Pathfinder");
    // Switching a staff member to youth with a blank role defaults by the new type.
    await updateRosterMember("club-1", staffId, { attendeeType: "YOUTH", role: "" }, actor, now);
    expect(staff().role).toBe("Pathfinder");
    // ...and back to staff, a blank role stays blank.
    await updateRosterMember("club-1", staffId, { attendeeType: "STAFF", role: "" }, actor, now);
    expect(staff().role).toBe("");
    // A typed role is kept as typed; an edit without role leaves it alone.
    await updateRosterMember("club-1", staffId, { role: "Counselor" }, actor, now);
    await updateRosterMember("club-1", staffId, { attendeeType: "YOUTH" }, actor, now);
    expect(staff().role).toBe("Counselor");
  });

  it("drops the old type's default role when a youth becomes staff, but keeps a typed role (#424)", async () => {
    const { memberId: formId } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Form" }, actor, { now });
    const { memberId: csvId } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Csv" }, actor, { now });
    const { memberId: typedId } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Typed", role: "TLT" }, actor, { now });
    const roleOf = (id: string) => db.members.find((member) => member.id === id)!.role;
    // The form sends the pre-filled "Pathfinder" along with the new type.
    await updateRosterMember("club-1", formId, { attendeeType: "STAFF", role: "Pathfinder" }, actor, now);
    expect(roleOf(formId)).toBe("");
    // A CSV row that only changes the type.
    await updateRosterMember("club-1", csvId, { attendeeType: "STAFF" }, actor, now);
    expect(roleOf(csvId)).toBe("");
    // A role the director typed stays.
    await updateRosterMember("club-1", typedId, { attendeeType: "STAFF" }, actor, now);
    expect(roleOf(typedId)).toBe("TLT");
  });

  it("requires a gender on a details edit when none is on file, but not for status alone (#424)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", { ...youth, gender: null }, actor, { now });
    const stored = () => db.members.find((member) => member.id === id)!;

    await expect(updateRosterMember("club-1", id, { firstName: "Renamed", role: "TLT" }, actor, now, { requireGender: true }))
      .rejects.toMatchObject({ code: "GENDER_REQUIRED", message: "Choose Male or Female." });
    expect(stored()).toMatchObject({ role: "Pathfinder", gender: null });

    await updateRosterMember("club-1", id, { status: "INACTIVE" }, actor, now, { requireGender: true });
    expect(stored().status).toBe("INACTIVE");

    // The CSV import doesn't ask for it: an update there may leave gender unknown.
    await updateRosterMember("club-1", id, { role: "TLT" }, actor, now);
    expect(stored().role).toBe("TLT");

    await updateRosterMember("club-1", id, { role: "Pathfinder", gender: "FEMALE" }, actor, now, { requireGender: true });
    // Once one is on file, later details edits that leave gender out are fine.
    await updateRosterMember("club-1", id, { firstName: "Again" }, actor, now, { requireGender: true });
    expect(stored()).toMatchObject({ gender: "FEMALE" });
  });

  it("deactivating keeps the person and their history", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    await updateRosterMember("club-1", id, { status: "INACTIVE" }, actor, now);
    expect(db.members[0]).toMatchObject({ status: "INACTIVE", sealedBirthDate: expect.any(String) });
    expect(mocks.writeAuditLog.mock.calls.at(-1)?.[0]).toMatchObject({ action: "CLUB_ROSTER_MEMBER_DEACTIVATED" });
    expect(await listRoster("club-1", "2026-27", now)).toHaveLength(1);
  });

  it("removing erases the details and deletes the person only when nothing else uses them", async () => {
    const { memberId: lone } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const { memberId: registered } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Other" }, actor, { now });
    db.otherReferences.add(db.members[1].personId as string);
    Object.assign(db.people[1], { normalizedEmail: "other@example.test", phone: "555-0103" });

    await removeRosterMember("club-1", lone, actor, now);
    await removeRosterMember("club-1", registered, actor, now);

    for (const member of db.members) {
      expect(member).toMatchObject({ status: "REMOVED", sealedBirthDate: null, personId: null, gender: null, role: "", removedAt: now });
    }
    expect(db.people.map((person) => person.firstName)).toEqual(["Other"]);
    // Each erased person leaves their unit and every unit label (#1690).
    for (const id of [lone, registered]) {
      for (const [field, data] of [["counselorMemberId", { counselorMemberId: null }], ["captainMemberId", { captainMemberId: null }], ["scribeMemberId", { scribeMemberId: null }]] as const) {
        expect(db.unitClears).toContainEqual({ where: { [field]: id }, data });
      }
    }
    expect(db.members.every((member) => member.unitId === null)).toBe(true);
    // Meeting attendance (#653) names the member by roster row, so it goes with them.
    expect(db.attendanceErased).toEqual([lone, registered]);
    // Contact fields are registration data (claiming, dedupe, matching): a registered person keeps them.
    expect(db.people[0]).toMatchObject({ normalizedEmail: "other@example.test", phone: "555-0103" });
    // A deleted person's transfer records (#489) keep no free text; a kept, registered person's are untouched.
    expect(db.transferBlanks).toEqual([
      { where: { id: { in: ["transfer-1"] } }, data: { requestedFirstName: "", requestedLastName: "", reason: "", staffNote: "" } },
      { where: { transferId: { in: ["transfer-1"] } }, data: { note: "" } },
      { where: { transferId: { in: ["transfer-1"] } }, data: { note: "" } },
    ]);
    expect(await listRoster("club-1", "2026-27", now)).toEqual([]);
    await expect(updateRosterMember("club-1", lone, { role: "Back" }, actor, now)).rejects.toMatchObject({ code: "MEMBER_REMOVED" });
  });

  it("removing a member whose only other record is a printed certificate still deletes the person (#2052)", async () => {
    const { memberId } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    db.requestedCountKeys.length = 0;
    await removeRosterMember("club-1", memberId, actor, now);
    // A certificate does not keep the person: its person column is cleared by the database, so the removal never counts it.
    expect(db.requestedCountKeys).not.toContain("clubCertificates");
    expect(db.people).toEqual([]);
  });

  it("removing a member with honor history deletes the person and their honor entries, and audits the count (#486)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const { memberId: otherId } = await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Other" }, actor, { now });
    const { memberId: elsewhereId } = await addRosterMember("club-2", "2026-27", { ...youth, firstName: "Elsewhere" }, actor, { now });
    const personOf = (memberId: string) => db.members.find((member) => member.id === memberId)!.personId as string;
    const personId = personOf(id);
    const otherPersonId = personOf(otherId);
    const elsewherePersonId = personOf(elsewhereId);
    db.honorEntries.push(
      { id: "entry-1", personId, organizationId: "club-1" },
      { id: "entry-2", personId, organizationId: "club-2" },
      { id: "entry-3", personId: otherPersonId, organizationId: "club-1" },
      { id: "entry-4", personId: elsewherePersonId, organizationId: "club-2" },
    );

    await removeRosterMember("club-1", id, actor, now);

    expect(db.members.find((member) => member.id === id)).toMatchObject({ status: "REMOVED", sealedBirthDate: null, personId: null });
    expect(db.people.some((person) => person.id === personId)).toBe(false);
    // Every entry for that person goes, whichever club recorded it; nobody else's does.
    expect(db.honorEntries.map((entry) => entry.id)).toEqual(["entry-3", "entry-4"]);
    expect(db.people.some((person) => person.id === otherPersonId)).toBe(true);
    expect(db.people.some((person) => person.id === elsewherePersonId)).toBe(true);
    const removal = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
    expect(removal.metadata).toMatchObject({ personDeleted: true, honorEntriesErased: 2 });
    expect(JSON.stringify(removal)).not.toContain("Test");
  });

  it("keeps the person and their honor history when something else still refers to them (#486)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.otherReferences.add(personId);
    db.honorEntries.push({ id: "entry-1", personId, organizationId: "club-1" });

    await removeRosterMember("club-1", id, actor, now);

    expect(db.people.some((person) => person.id === personId)).toBe(true);
    expect(db.honorEntries).toHaveLength(1);
    const removal = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
    expect(removal.metadata).toMatchObject({ personDeleted: false, honorEntriesErased: 0 });
  });

  it("keeps the person when a responsible-adult declaration or review item refers to them (#131)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.guardianReferences.add(personId);

    await removeRosterMember("club-1", id, actor, now);

    // The foreign keys are `onDelete: Restrict`, so deleting the person would fail; the guard keeps them instead.
    expect(db.people.some((person) => person.id === personId)).toBe(true);
    const removal = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
    expect(removal.metadata).toMatchObject({ personDeleted: false });
  });

  it("keeps the person when merge history or an anonymization record refers to them (#127)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.mergeReferences.add(personId);

    await removeRosterMember("club-1", id, actor, now);

    // Those foreign keys are `onDelete: Restrict`, so deleting the person would fail the removal with a 500.
    expect(db.people.some((person) => person.id === personId)).toBe(true);
    const removal = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
    expect(removal.metadata).toMatchObject({ personDeleted: false });
  });

  it("keeps the person when an anonymization record refers to them (#127)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.anonymizedReferences.add(personId);

    await removeRosterMember("club-1", id, actor, now);

    expect(db.people.some((person) => person.id === personId)).toBe(true);
  });

  it("keeps the person while a sealed health copy refers to them, and tells the director nothing new (#924)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.snapshotReferences.add(personId);

    await removeRosterMember("club-1", id, actor, now);

    // The copy's person key is `onDelete: Restrict` and the copy outlives the roster row: the person stays.
    // `nameKept` (what the director is told) is for ordered items only, so a sealed copy changes nothing they see.
    expect(db.people.some((person) => person.id === personId)).toBe(true);
    const removal = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
    expect(removal.metadata).toMatchObject({ personDeleted: false, nameKept: false });
  });

  it("cancels an open order need, deletes the person, and audits the count (#566)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.needs.push({ id: "need-1", organizationId: "club-1", personId, status: "NEEDED" });

    await removeRosterMember("club-1", id, actor, now);

    expect(db.needs).toEqual([]);
    expect(db.people.some((person) => person.id === personId)).toBe(false);
    const audits = mocks.writeAuditLog.mock.calls.map(([entry]) => entry);
    expect(audits.find((entry) => entry.action === "CLUB_ORDER_NEEDS_CANCELLED_ON_REMOVAL").metadata).toMatchObject({ needCount: 1 });
    expect(audits.find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED").metadata).toMatchObject({ personDeleted: true, ordersCancelled: 1 });
  });

  it("keeps the person and an already-ordered need, ending only the membership (#566)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.needs.push(
      { id: "need-open", organizationId: "club-1", personId, status: "NEEDED" },
      { id: "need-ordered", organizationId: "club-1", personId, status: "ORDERED" },
    );

    await removeRosterMember("club-1", id, actor, now);

    expect(db.needs.map((need) => need.id)).toEqual(["need-ordered"]);
    expect(db.people.some((person) => person.id === personId)).toBe(true);
    expect(db.members[0]).toMatchObject({ status: "REMOVED", personId: null });
    const removal = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
    expect(removal.metadata).toMatchObject({ personDeleted: false, ordersCancelled: 1 });
  });

  it("deletes this club's class completion with the person (#566)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.classCompletions.push({ id: "c1", organizationId: "club-1", personId });

    await removeRosterMember("club-1", id, actor, now);

    expect(db.classCompletions).toEqual([]);
    expect(db.people.some((person) => person.id === personId)).toBe(false);
  });

  it("keeps the person when another club has a class completion for them (#566)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.classCompletions.push({ id: "c2", organizationId: "club-2", personId });

    await removeRosterMember("club-1", id, actor, now);

    expect(db.people.some((person) => person.id === personId)).toBe(true);
    expect(db.classCompletions).toHaveLength(1);
  });

  it("erases the TLT director's record with a kept person unless they are still an active TLT elsewhere (#1686)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.classCompletions.push({ id: "c3", organizationId: "club-2", personId });

    await removeRosterMember("club-1", id, actor, now);

    expect(db.people.some((person) => person.id === personId)).toBe(true);
    expect(db.tltProfilesErased).toEqual([personId]);
  });

  it("deletes the club's Master Guide candidate row with the membership and counts it in the audit entry (#1698)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.classCompletions.push({ id: "c6", organizationId: "club-2", personId });

    await removeRosterMember("club-1", id, actor, now);

    expect(db.masterGuideErased).toEqual([{ organizationId: "club-1", personId }]);
    const removal = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
    expect(removal.metadata).toMatchObject({ masterGuideCandidatesErased: 1 });
  });

  it("keeps the Master Guide candidate while the person has another non-removed row in the same club (#1698)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.members.push({ id: "old-year-row", organizationId: "club-1", clubYear: "2025-26", personId, attendeeType: "YOUTH", isTlt: false, status: "ACTIVE" });

    await removeRosterMember("club-1", id, actor, now);

    expect(db.masterGuideErased).toEqual([]);
    const removal = mocks.writeAuditLog.mock.calls.map(([entry]) => entry).find((entry) => entry.action === "CLUB_ROSTER_MEMBER_REMOVED");
    expect(removal.metadata).toMatchObject({ masterGuideCandidatesErased: 0 });
  });

  it("keeps the TLT director's record while the kept person has another active TLT roster row (#1686)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.classCompletions.push({ id: "c4", organizationId: "club-2", personId });
    db.members.push({ id: "other-row", organizationId: "club-2", clubYear: "2025-26", personId, attendeeType: "YOUTH", isTlt: true, status: "ACTIVE" });

    await removeRosterMember("club-1", id, actor, now);

    expect(db.tltProfilesErased).toEqual([]);
  });

  it("keeps the TLT director's record while the kept person has a paused (inactive) TLT roster row (#1686)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.classCompletions.push({ id: "c5", organizationId: "club-2", personId });
    db.members.push({ id: "paused-row", organizationId: "club-2", clubYear: "2026-27", personId, attendeeType: "YOUTH", isTlt: true, status: "INACTIVE" });

    await removeRosterMember("club-1", id, actor, now);

    expect(db.tltProfilesErased).toEqual([]);
  });

  it("keeps only the name when an ordered need remains: email and phone erased (#566)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    Object.assign(db.people.find((person) => person.id === personId)!, { normalizedEmail: "test.youth@example.test", phone: "555-0100" });
    db.needs.push({ id: "need-ordered", organizationId: "club-1", personId, status: "ORDERED" });

    const removed = await removeRosterMember("club-1", id, actor, now);

    expect(removed).toEqual({ personId, nameKept: true });
    expect(db.blankedTransferWhere).toEqual([{ status: { not: "PENDING" } }]);
    expect(db.people.find((person) => person.id === personId)).toMatchObject({ firstName: "Test", lastName: "Youth", normalizedEmail: null, phone: null });
    expect(db.transferBlanks.length).toBeGreaterThan(0);
    expect(db.members[0]).toMatchObject({ status: "REMOVED", personId: null, sealedBirthDate: null });
  });

  it("leaves another club's open need alone and keeps the person whole (#566)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    Object.assign(db.people.find((person) => person.id === personId)!, { normalizedEmail: "test.youth@example.test" });
    db.needs.push({ id: "need-mine", organizationId: "club-1", personId, status: "NEEDED" }, { id: "need-other", organizationId: "club-2", personId, status: "NEEDED" });

    const removed = await removeRosterMember("club-1", id, actor, now);

    expect(db.needs.map((need) => need.id)).toEqual(["need-other"]);
    expect(removed.nameKept).toBe(false);
    expect(db.people.find((person) => person.id === personId)).toMatchObject({ normalizedEmail: "test.youth@example.test" });
  });

  it("keeps a roster entry under a retention hold, and words the refusal for who is asking", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    db.holds.push({ id: "hold-1", scope: "PERSON", personId, eventId: null });

    await expect(removeRosterMember("club-1", id, actor, now)).rejects.toMatchObject({
      code: "MEMBER_CANNOT_BE_REMOVED",
      message: expect.stringContaining("conference office needs to keep this record"),
    });
    await expect(removeRosterMember("club-1", id, { userId: "staff-1" }, now)).rejects.toMatchObject({ message: expect.stringContaining("retention hold") });
    expect(db.members[0]).toMatchObject({ status: "ACTIVE", personId });
    expect(db.people.some((person) => person.id === personId)).toBe(true);
  });

  it("does not write a name onto an anonymized record", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    Object.assign(db.people[0]!, { firstName: "Anonymized", lastName: "Person", anonymizedAt: now });

    await expect(updateRosterMember("club-1", id, { firstName: "Test", lastName: "Youth" }, actor, now)).rejects.toMatchObject({ code: "PERSON_ANONYMIZED" });
    expect(db.people[0]).toMatchObject({ firstName: "Anonymized", lastName: "Person" });
  });

  it("takes the club lock before reading the member or erasing anything (#566)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    db.calls.length = 0;

    await removeRosterMember("club-1", id, actor, now);

    // The hold table first, then the club lock; the hold check runs before the row is erased.
    expect(db.calls.slice(0, 6)).toEqual(["hold-lock", "lock", "find-member", "person-row-lock", "hold-lock", "erase-row"]);
  });

  it("keeps a registered person's email and phone even with an ordered need, and says the name stays (#566)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    const personId = db.members[0].personId as string;
    Object.assign(db.people.find((person) => person.id === personId)!, { normalizedEmail: "reg@example.test", phone: "555-0104" });
    db.otherReferences.add(personId);
    db.needs.push({ id: "need-ordered", organizationId: "club-1", personId, status: "ORDERED" });

    const removed = await removeRosterMember("club-1", id, actor, now);

    expect(removed.nameKept).toBe(true);
    expect(db.people.find((person) => person.id === personId)).toMatchObject({ normalizedEmail: "reg@example.test", phone: "555-0104" });
    expect(db.blankedTransferWhere).toEqual([]);
  });

  it("does not say the name stays when the person was kept for another reason (#566)", async () => {
    const { memberId: id } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    db.otherReferences.add(db.members[0].personId as string);

    expect((await removeRosterMember("club-1", id, actor, now)).nameKept).toBe(false);
  });
  it("clears the youth director contact answer when a member is moved off Youth (#1685)", async () => {
    const { memberId } = await addRosterMember("club-1", "2026-27", youth, actor, { now, directContact: "AGREED" });
    expect(db.members[0]).toMatchObject({ directContact: "AGREED" });
    await updateRosterMember("club-1", memberId, { attendeeType: "STAFF", role: "Counselor" }, actor, now);
    expect(db.members[0]).toMatchObject({ attendeeType: "STAFF", directContact: null, directContactChangedAt: null, directContactChangedByAccountId: null, directContactChangedByUserId: null });
  });

  describe("TLT flag (#1851)", () => {
    it("stores the flag on a youth and lists it", async () => {
      await addRosterMember("club-1", "2026-27", { ...youth, isTlt: true }, actor, { now });
      expect(db.members[0]).toMatchObject({ attendeeType: "YOUTH", isTlt: true, classLevel: null });
      const [member] = await listRoster("club-1", "2026-27", now);
      expect(member!.isTlt).toBe(true);
    });

    it("defaults to not TLT, and keeps it off for anyone who is not a youth", async () => {
      await addRosterMember("club-1", "2026-27", youth, actor, { now });
      expect(db.members[0]).toMatchObject({ isTlt: false });
      await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Sam", attendeeType: "STAFF", role: "Counselor", isTlt: true }, actor, { now });
      expect(db.members[1]).toMatchObject({ attendeeType: "STAFF", isTlt: false });
    });

    it("edits the flag, and an edit that does not mention it leaves it alone", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
      await updateRosterMember("club-1", memberId, { isTlt: true }, actor, now);
      expect(db.members[0]).toMatchObject({ isTlt: true });
      await updateRosterMember("club-1", memberId, { role: "Pathfinder", classLevel: "BASIC_STAFF_TRAINING" }, actor, now);
      expect(db.members[0]).toMatchObject({ isTlt: true, classLevel: "BASIC_STAFF_TRAINING" });
      await updateRosterMember("club-1", memberId, { isTlt: false }, actor, now);
      expect(db.members[0]).toMatchObject({ isTlt: false });
    });

    it("clears the flag when a type change moves the member off Youth, and refuses to set it on a non-youth", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, isTlt: true }, actor, { now });
      await updateRosterMember("club-1", memberId, { attendeeType: "STAFF" }, actor, now);
      expect(db.members[0]).toMatchObject({ attendeeType: "STAFF", isTlt: false });
      await updateRosterMember("club-1", memberId, { isTlt: true }, actor, now);
      expect(db.members[0]).toMatchObject({ isTlt: false });
      await updateRosterMember("club-1", memberId, { attendeeType: "YOUTH" }, actor, now);
      expect(db.members[0]).toMatchObject({ attendeeType: "YOUTH", isTlt: false });
    });

    it("erases the flag when the member is removed", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, isTlt: true }, actor, { now });
      await removeRosterMember("club-1", memberId, actor, now);
      expect(db.members[0]).toMatchObject({ status: "REMOVED", isTlt: false });
    });
  });

  describe("baptized (#1852)", () => {
    it("stores it for any member type and lists it for everyone, school details or not", async () => {
      await addRosterMember("club-1", "2026-27", { ...youth, baptized: "YES" }, actor, { now });
      await addRosterMember("club-1", "2026-27", { ...youth, firstName: "Sam", attendeeType: "STAFF", role: "Counselor", baptized: "NOT_SURE" }, actor, { now });
      expect(db.members.map((row) => row.baptized)).toEqual(["YES", "NOT_SURE"]);
      const plain = await listRoster("club-1", "2026-27", now);
      expect(plain.map((member) => member.baptized).sort()).toEqual(["NOT_SURE", "YES"]);
      expect("churchMember" in plain[0]!).toBe(false);
    });

    it("is optional, edits on its own, and keeps through a move to staff", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, baptized: "NO" }, actor, { now });
      await updateRosterMember("club-1", memberId, { role: "Scribe" }, actor, now);
      expect(db.members[0]).toMatchObject({ baptized: "NO" });
      await updateRosterMember("club-1", memberId, { baptized: "YES" }, actor, now);
      expect(db.members[0]).toMatchObject({ baptized: "YES" });
      await updateRosterMember("club-1", memberId, { attendeeType: "STAFF" }, actor, now);
      expect(db.members[0]).toMatchObject({ baptized: "YES" });
      await updateRosterMember("club-1", memberId, { baptized: null }, actor, now);
      expect(db.members[0]).toMatchObject({ baptized: null });
    });

    it("saves a baptized-only edit and audits the field name, not the value", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
      mocks.writeAuditLog.mockClear();
      await updateRosterMember("club-1", memberId, { baptized: "YES" }, actor, now);
      expect(db.members[0]).toMatchObject({ baptized: "YES" });
      const entry = mocks.writeAuditLog.mock.calls.map((call) => call[0]).find((call) => call.action === "CLUB_ROSTER_MEMBER_UPDATED");
      expect(entry.metadata).toMatchObject({ fields: ["baptized"] });
      expect(JSON.stringify(entry)).not.toContain("YES");
    });

    it("is erased on removal and never written into the audit log as a value", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...youth, baptized: "NOT_SURE" }, actor, { now });
      await updateRosterMember("club-1", memberId, { baptized: "YES" }, actor, now);
      expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain("NOT_SURE");
      await removeRosterMember("club-1", memberId, actor, now);
      expect(db.members[0]).toMatchObject({ status: "REMOVED", baptized: null });
    });
  });

  describe("grade, school type and church membership (#1664, #1668)", () => {
    const withSchool = { ...youth, schoolGrade: "GRADE_7" as const, schoolType: "PUBLIC_SCHOOL" as const, churchMember: "NOT_SURE" as const };

    it("stores all three on a youth and lists the grade for everyone", async () => {
      await addRosterMember("club-1", "2026-27", withSchool, actor, { now });
      expect(db.members[0]).toMatchObject({ schoolGrade: "GRADE_7", schoolType: "PUBLIC_SCHOOL", churchMember: "NOT_SURE" });
      const [member] = await listRoster("club-1", "2026-27", now);
      expect(member!.schoolGrade).toBe("GRADE_7");
    });

    it("leaves school type and church membership out of the list unless the caller is allowed them", async () => {
      await addRosterMember("club-1", "2026-27", withSchool, actor, { now });
      const [plain] = await listRoster("club-1", "2026-27", now);
      expect("schoolType" in plain!).toBe(false);
      expect("churchMember" in plain!).toBe(false);
      expect(JSON.stringify(plain)).not.toContain("PUBLIC_SCHOOL");
      const [allowed] = await listRoster("club-1", "2026-27", now, { includeSchoolDetails: true });
      expect(allowed).toMatchObject({ schoolGrade: "GRADE_7", schoolType: "PUBLIC_SCHOOL", churchMember: "NOT_SURE" });
    });

    it("keeps none of them for a staff member, on add and when a youth becomes staff", async () => {
      await addRosterMember("club-1", "2026-27", { ...withSchool, firstName: "Sam", attendeeType: "STAFF", role: "Counselor" }, actor, { now });
      expect(db.members[0]).not.toMatchObject({ schoolGrade: "GRADE_7" });
      const { memberId } = await addRosterMember("club-1", "2026-27", { ...withSchool, firstName: "Kim" }, actor, { now });
      await updateRosterMember("club-1", memberId, { attendeeType: "STAFF" }, actor, now);
      expect(db.members[1]).toMatchObject({ schoolGrade: null, schoolType: null, churchMember: null });
    });

    it("edits them, and an edit that does not mention them leaves them alone", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", withSchool, actor, { now });
      await updateRosterMember("club-1", memberId, { role: "TLT" }, actor, now);
      expect(db.members[0]).toMatchObject({ schoolGrade: "GRADE_7", schoolType: "PUBLIC_SCHOOL" });
      await updateRosterMember("club-1", memberId, { schoolGrade: "GRADE_8", schoolType: null }, actor, now);
      expect(db.members[0]).toMatchObject({ schoolGrade: "GRADE_8", schoolType: null, churchMember: "NOT_SURE" });
    });

    it("erases them with the rest when the member is removed", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", withSchool, actor, { now });
      await removeRosterMember("club-1", memberId, actor, now);
      expect(db.members[0]).toMatchObject({ status: "REMOVED", schoolGrade: null, schoolType: null, churchMember: null });
    });

    it("never writes a grade, school type or church value into the audit log", async () => {
      const { memberId } = await addRosterMember("club-1", "2026-27", withSchool, actor, { now });
      await updateRosterMember("club-1", memberId, { schoolType: "HOMESCHOOL" }, actor, now);
      const text = JSON.stringify(mocks.writeAuditLog.mock.calls);
      for (const value of ["GRADE_7", "PUBLIC_SCHOOL", "HOMESCHOOL", "NOT_SURE"]) expect(text).not.toContain(value);
    });
  });
});

describe("club roster while the personal-data key is unavailable (#1652)", () => {
  const ring = { current: { version: 1, ikm: Buffer.alloc(32, 51) } };

  async function addWhileReadyThenLock() {
    setDataKeyStateForTests({ kind: "ready", ring });
    const { memberId } = await addRosterMember("club-1", "2026-27", youth, actor, { now });
    expect((db.members[0].sealedBirthDate as string).startsWith("d1.")).toBe(true);
    setDataKeyStateForTests({ kind: "unavailable", reason: "access-denied" });
    return memberId;
  }

  beforeEach(() => resetDataKeyringForTests());

  it("keeps the stored birth date and saves everything else about a member", async () => {
    const id = await addWhileReadyThenLock();
    const sealedBefore = db.members[0].sealedBirthDate;
    await updateRosterMember("club-1", id, { role: "TLT" }, actor, now);
    expect(db.members[0]).toMatchObject({ role: "TLT", sealedBirthDate: sealedBefore });
  });

  it("lists the roster with the age unknown instead of failing", async () => {
    await addWhileReadyThenLock();
    const [member] = await listRoster("club-1", "2026-27", now);
    expect(member).toMatchObject({ firstName: "Test", age: null });
  });

  it("refuses a name change that needs the birth date for the duplicate check, with a clear message", async () => {
    const id = await addWhileReadyThenLock();
    await expect(updateRosterMember("club-1", id, { firstName: "Renamed" }, actor, now))
      .rejects.toMatchObject({ code: "DATA_KEY_UNAVAILABLE", message: expect.stringContaining("Birth dates are locked") });
    expect(db.members[0].sealedBirthDate).toEqual(expect.any(String));
  });

  it("refuses to add the same name while its birth date is locked, and cannot seal any new one", async () => {
    await addWhileReadyThenLock();
    await expect(addRosterMember("club-1", "2026-27", youth, actor, { now })).rejects.toMatchObject({ code: "DATA_KEY_UNAVAILABLE" });
    await expect(addRosterMember("club-1", "2026-27", { ...youth, firstName: "Other" }, actor, { now })).rejects.toBeInstanceOf(DataKeyUnavailableError);
    expect(db.members).toHaveLength(1);
  });

  it("refuses to reveal birth dates, writes no audit entry for it, and shows no blanks", async () => {
    await addWhileReadyThenLock();
    mocks.writeAuditLog.mockClear();
    await expect(revealRosterBirthDates("club-1", "2026-27", actor)).rejects.toMatchObject({ code: "DATA_KEY_UNAVAILABLE" });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

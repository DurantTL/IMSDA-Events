import { beforeEach, describe, expect, it, vi } from "vitest";

/** Club units (#1690) against a mocked database: the switch, every write's checks and audit, and what deleting a unit does. Synthetic data only. */

const mocks = vi.hoisted(() => {
  const prisma = {
    $transaction: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
    clubUnit: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    clubRosterMember: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), updateMany: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
    clubUnitScore: { count: vi.fn(), groupBy: vi.fn() },
  };
  return { prisma, writeAuditLog: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { setClubFeature } from "@/modules/club-features/repository";
import {
  ClubUnitError,
  assignClubUnitMember,
  clubUnitsAvailable,
  createClubUnit,
  deleteClubUnit,
  loadClubUnits,
  rosterUnitOptions,
  unitNamesByMember,
  updateClubUnit,
} from "@/modules/club-units/repository";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

const now = new Date("2026-11-12T12:00:00.000Z");
const actor = { accountId: "account-1" };
const director = clubCapabilities("DIRECTOR");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.clubOptionalFeature.createMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubOptionalFeature.deleteMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubUnit.findMany.mockResolvedValue([]);
  mocks.prisma.clubUnit.findFirst.mockResolvedValue({ id: "unit-1", name: "Blue Hawks" });
  mocks.prisma.clubUnit.create.mockResolvedValue({ id: "unit-1", name: "Blue Hawks" });
  mocks.prisma.clubUnit.deleteMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubRosterMember.findFirst.mockResolvedValue({ id: "m1", unitId: null });
  mocks.prisma.clubRosterMember.count.mockResolvedValue(3);
  mocks.prisma.clubUnitScore.count.mockResolvedValue(0);
  mocks.prisma.clubUnitScore.groupBy.mockResolvedValue([]);
});

describe("switching units on and off", () => {
  it("is audited when switched on, with the club, the feature and the director's account", async () => {
    await setClubFeature("club-1", "club-units", true, actor);
    expect(mocks.prisma.clubOptionalFeature.createMany).toHaveBeenCalledWith({ data: [{ organizationId: "club-1", featureKey: "club-units", enabledByAccountId: "account-1" }], skipDuplicates: true });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CLUB_FEATURE_ENABLED", entityId: "club-1", metadata: expect.objectContaining({ featureKey: "club-units", actorAttendeeAccountId: "account-1" }) }),
      expect.anything(),
    );
  });

  it("is audited when switched off, and keeps the club's units", async () => {
    await setClubFeature("club-1", "club-units", false, actor);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_FEATURE_DISABLED" }), expect.anything());
    expect(mocks.prisma.clubUnit.deleteMany).not.toHaveBeenCalled();
  });

  it("offers units only to someone who may manage them and only while on", async () => {
    expect(await clubUnitsAvailable("club-1", director)).toBe(true);
    expect(await clubUnitsAvailable("club-1", clubCapabilities("REGISTRAR"))).toBe(false);
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    expect(await clubUnitsAvailable("club-1", director)).toBe(false);
    expect(await rosterUnitOptions("club-1", "2026-27")).toBeNull();
    expect(await unitNamesByMember("club-1", "2026-27")).toBeNull();
    expect(await loadClubUnits("club-1", director, now)).toBeNull();
    expect(mocks.prisma.clubUnit.findMany).not.toHaveBeenCalled();
  });
});

describe("reading units", () => {
  it("lists units for the club year with their active members, the unplaced and the people to pick roles from", async () => {
    mocks.prisma.clubUnit.findMany.mockResolvedValue([
      { id: "u2", name: "Red Hawks", counselorMemberId: null, captainMemberId: null, scribeMemberId: null },
      { id: "u1", name: "Blue Hawks", counselorMemberId: "m3", captainMemberId: "m1", scribeMemberId: "gone" },
    ]);
    mocks.prisma.clubRosterMember.findMany.mockResolvedValue([
      { id: "m1", attendeeType: "YOUTH", status: "ACTIVE", unitId: "u1", person: { firstName: "Ann", lastName: "Example" } },
      { id: "m2", attendeeType: "YOUTH", status: "ACTIVE", unitId: null, person: { firstName: "Zed", lastName: "Sample" } },
      { id: "m3", attendeeType: "ADULT", status: "ACTIVE", unitId: null, person: { firstName: "Dana", lastName: "Sample" } },
      { id: "m4", attendeeType: "YOUTH", status: "INACTIVE", unitId: "u1", person: { firstName: "Old", lastName: "Member" } },
    ]);
    mocks.prisma.clubUnitScore.groupBy.mockResolvedValue([{ unitId: "u1", _count: { _all: 4 } }]);
    const result = (await loadClubUnits("club-1", director, now))!;
    expect(Object.fromEntries(result.units.map((unit) => [unit.id, unit.scoreCount]))).toEqual({ u1: 4, u2: 0 });
    expect(mocks.prisma.clubUnit.findMany.mock.calls[0]![0].where).toEqual({ organizationId: "club-1", clubYear: "2026-27" });
    expect(mocks.prisma.clubRosterMember.findMany.mock.calls[0]![0].where).toEqual({ organizationId: "club-1", clubYear: "2026-27", status: { not: "REMOVED" } });
    expect(result.units.map((unit) => unit.name)).toEqual(["Blue Hawks", "Red Hawks"]);
    expect(result.units[0]!.members.map((member) => member.name)).toEqual(["Ann Example"]);
    expect(result.units[0]!.captain?.name).toBe("Ann Example");
    expect(result.units[0]!.counselor?.name).toBe("Dana Sample");
    expect(result.units[0]!.scribe).toBeNull();
    expect(result.unplaced.map((person) => person.name)).toEqual(["Dana Sample", "Zed Sample"].sort((a, b) => a.localeCompare(b)));
    expect(result.people).toHaveLength(4);
  });

  it("treats a link to another year's unit as unplaced, and lists no inactive person in a unit", async () => {
    mocks.prisma.clubUnit.findMany.mockResolvedValue([{ id: "u1", name: "Blue Hawks", counselorMemberId: null, captainMemberId: null, scribeMemberId: null }]);
    mocks.prisma.clubRosterMember.findMany.mockResolvedValue([
      { id: "m1", attendeeType: "YOUTH", status: "ACTIVE", unitId: "last-years-unit", person: { firstName: "Ann", lastName: "Example" } },
      { id: "m2", attendeeType: "YOUTH", status: "INACTIVE", unitId: "u1", person: { firstName: "Old", lastName: "Member" } },
    ]);
    const result = (await loadClubUnits("club-1", director, now))!;
    expect(result.unplaced.map((person) => person.id)).toEqual(["m1"]);
    expect(result.units[0]!.members).toEqual([]);
  });

  it("gives unit names by member for an export", async () => {
    mocks.prisma.clubUnit.findMany.mockResolvedValue([{ name: "Blue Hawks", members: [{ id: "m1" }, { id: "m2" }] }]);
    expect(await unitNamesByMember("club-1", "2026-27")).toEqual({ m1: "Blue Hawks", m2: "Blue Hawks" });
  });
});

describe("creating a unit", () => {
  it("saves it for the current club year, attributed, and audits it without the name", async () => {
    await createClubUnit("club-1", { name: "Blue Hawks" }, actor, now);
    expect(mocks.prisma.clubUnit.create.mock.calls[0]![0].data).toEqual({ organizationId: "club-1", clubYear: "2026-27", name: "Blue Hawks", createdByAccountId: "account-1" });
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry).toMatchObject({ action: "CLUB_UNIT_CREATED", entityType: "ClubUnit", metadata: { organizationId: "club-1", clubYear: "2026-27", actorAttendeeAccountId: "account-1" } });
    expect(JSON.stringify(entry)).not.toContain("Blue Hawks");
  });

  it("records staff acting as the director by user and act-as, and a Clubs Administrator as one", async () => {
    await createClubUnit("club-1", { name: "Blue Hawks" }, { userId: "staff-1", actAsId: "act-1", viaClubsAdministrator: true }, now);
    expect(mocks.prisma.clubUnit.create.mock.calls[0]![0].data.createdByUserId).toBe("staff-1");
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ actorUserId: "staff-1", metadata: { actAsId: "act-1", actorRole: "CLUBS_ADMINISTRATOR" } });
  });

  it("refuses while units are off, a name already used (any case), and a full club, writing nothing", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValueOnce(null);
    await expect(createClubUnit("club-1", { name: "A" }, actor, now)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    mocks.prisma.clubUnit.findMany.mockResolvedValueOnce([{ name: "BLUE HAWKS" }]);
    await expect(createClubUnit("club-1", { name: "Blue Hawks" }, actor, now)).rejects.toMatchObject({ code: "NAME_TAKEN" });
    mocks.prisma.clubUnit.findMany.mockResolvedValueOnce(Array.from({ length: 30 }, (_, index) => ({ name: `Unit ${index}` })));
    await expect(createClubUnit("club-1", { name: "One more" }, actor, now)).rejects.toMatchObject({ code: "LIMIT_REACHED" });
    expect(mocks.prisma.clubUnit.create).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("changing a unit", () => {
  it("renames it and sets or clears the three roles, audited by which fields changed", async () => {
    await updateClubUnit("club-1", "unit-1", { name: "Red Hawks", counselorMemberId: "m9", captainMemberId: null }, actor, now);
    expect(mocks.prisma.clubUnit.findFirst.mock.calls[0]![0].where).toEqual({ id: "unit-1", organizationId: "club-1", clubYear: "2026-27" });
    expect(mocks.prisma.clubUnit.update).toHaveBeenCalledWith({ where: { id: "unit-1" }, data: { name: "Red Hawks", counselorMemberId: "m9", captainMemberId: null } });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_UNIT_UPDATED", metadata: { changed: ["name", "counselor", "captain"] } });
  });

  it("only accepts a person on this club's roster this year, who is not removed", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValueOnce(null);
    await expect(updateClubUnit("club-1", "unit-1", { scribeMemberId: "other-club-member" }, actor, now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(mocks.prisma.clubRosterMember.findFirst.mock.calls[0]![0].where).toEqual({ id: "other-club-member", organizationId: "club-1", clubYear: "2026-27", status: { not: "REMOVED" } });
    expect(mocks.prisma.clubUnit.update).not.toHaveBeenCalled();
  });

  it("refuses another club's or a made-up unit with the same not found, and a name another unit has", async () => {
    mocks.prisma.clubUnit.findFirst.mockResolvedValueOnce(null);
    await expect(updateClubUnit("club-1", "unit-of-club-2", { name: "A" }, actor, now)).rejects.toMatchObject({ code: "UNIT_NOT_FOUND" });
    mocks.prisma.clubUnit.findMany.mockResolvedValueOnce([{ name: "red hawks" }]);
    await expect(updateClubUnit("club-1", "unit-1", { name: "Red Hawks" }, actor, now)).rejects.toMatchObject({ code: "NAME_TAKEN" });
    expect(mocks.prisma.clubUnit.update).not.toHaveBeenCalled();
  });

  it("writes and audits nothing when nothing changed", async () => {
    await updateClubUnit("club-1", "unit-1", { name: "Blue Hawks" }, actor, now);
    expect(mocks.prisma.clubUnit.update).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("deleting a unit", () => {
  it("deletes only the unit, counts the members it unassigns, and never touches a roster member row", async () => {
    expect(await deleteClubUnit("club-1", "unit-1", actor, now)).toEqual({ unassigned: 3 });
    expect(mocks.prisma.clubUnit.deleteMany).toHaveBeenCalledWith({ where: { id: "unit-1", organizationId: "club-1" } });
    expect(mocks.prisma.clubRosterMember.count).toHaveBeenCalledWith({ where: { organizationId: "club-1", unitId: "unit-1", status: "ACTIVE" } });
    expect(mocks.prisma.clubRosterMember.delete).not.toHaveBeenCalled();
    expect(mocks.prisma.clubRosterMember.deleteMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_UNIT_DELETED", metadata: { membersUnassigned: 3 } });
    // A club that never scored has no scoresDeleted in its audit entry.
    expect(mocks.writeAuditLog.mock.calls[0]![0].metadata).not.toHaveProperty("scoresDeleted");
  });

  it("counts the unit scores (#494) that go with the unit in the audit", async () => {
    mocks.prisma.clubUnitScore.count.mockResolvedValue(9);
    await deleteClubUnit("club-1", "unit-1", actor, now);
    expect(mocks.prisma.clubUnitScore.count).toHaveBeenCalledWith({ where: { unitId: "unit-1" } });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ metadata: { membersUnassigned: 3, scoresDeleted: 9 } });
  });

  it("refuses another club's unit and a switched-off feature", async () => {
    mocks.prisma.clubUnit.findFirst.mockResolvedValueOnce(null);
    await expect(deleteClubUnit("club-1", "unit-of-club-2", actor, now)).rejects.toMatchObject({ code: "UNIT_NOT_FOUND" });
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValueOnce(null);
    await expect(deleteClubUnit("club-1", "unit-1", actor, now)).rejects.toBeInstanceOf(ClubUnitError);
    expect(mocks.prisma.clubUnit.deleteMany).not.toHaveBeenCalled();
  });
});

describe("placing a member", () => {
  it("puts the member in one unit (placing again moves them), audited with ids only", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue({ id: "m1", unitId: "unit-0" });
    await assignClubUnitMember("club-1", "m1", "unit-1", actor, now);
    expect(mocks.prisma.clubRosterMember.updateMany).toHaveBeenCalledWith({ where: { id: "m1", organizationId: "club-1" }, data: { unitId: "unit-1" } });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_UNIT_MEMBER_PLACED", metadata: { memberId: "m1", fromUnitId: "unit-0" } });
  });

  it("takes a member out with null", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue({ id: "m1", unitId: "unit-1" });
    await assignClubUnitMember("club-1", "m1", null, actor, now);
    expect(mocks.prisma.clubRosterMember.updateMany).toHaveBeenCalledWith({ where: { id: "m1", organizationId: "club-1" }, data: { unitId: null } });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_UNIT_MEMBER_REMOVED" });
  });

  it("does nothing when the member is already there", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue({ id: "m1", unitId: "unit-1" });
    await assignClubUnitMember("club-1", "m1", "unit-1", actor, now);
    expect(mocks.prisma.clubRosterMember.updateMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("answers a unit deleted at the same moment with the unit's not found", async () => {
    const { Prisma } = await import("@prisma/client");
    mocks.prisma.clubRosterMember.updateMany.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("fk", { code: "P2003", clientVersion: "test" }));
    await expect(assignClubUnitMember("club-1", "m1", "unit-1", actor, now)).rejects.toMatchObject({ code: "UNIT_NOT_FOUND" });
  });

  it("refuses a person of another club or another year, a removed person and another club's unit", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValueOnce(null);
    await expect(assignClubUnitMember("club-1", "someone-else", "unit-1", actor, now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(mocks.prisma.clubRosterMember.findFirst.mock.calls[0]![0].where).toEqual({ id: "someone-else", organizationId: "club-1", clubYear: "2026-27", status: "ACTIVE" });
    mocks.prisma.clubUnit.findFirst.mockResolvedValueOnce(null);
    await expect(assignClubUnitMember("club-1", "m1", "unit-of-club-2", actor, now)).rejects.toMatchObject({ code: "UNIT_NOT_FOUND" });
    expect(mocks.prisma.clubRosterMember.updateMany).not.toHaveBeenCalled();
  });
});

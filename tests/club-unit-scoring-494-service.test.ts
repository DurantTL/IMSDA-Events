import { beforeEach, describe, expect, it, vi } from "vitest";

/** Club unit scoring (#494) against a mocked database: the switch, every write's checks and audit, and the totals. Synthetic data only. */

const mocks = vi.hoisted(() => {
  const prisma = {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    clubOptionalFeature: { findUnique: vi.fn() },
    clubScoringItem: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    clubUnitScore: { findMany: vi.fn(), count: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn(), groupBy: vi.fn() },
    clubUnit: { findMany: vi.fn() },
    clubMeetingNote: { findMany: vi.fn(), findFirst: vi.fn() },
  };
  return { prisma, writeAuditLog: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import {
  ClubUnitScoringError,
  clubUnitScoringAvailable,
  clubUnitScoringStatus,
  createClubScoringItem,
  deleteClubScoringItem,
  loadClubUnitScoring,
  saveClubMeetingScores,
  scoreCountsByMeeting,
  scoreCountsByUnit,
  updateClubScoringItem,
} from "@/modules/club-unit-scoring/repository";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

const now = new Date("2026-11-12T12:00:00.000Z");
const actor = { accountId: "account-1" };
const staffActor = { userId: "staff-1", actAsId: "act-1", viaClubsAdministrator: true as const };
const p = mocks.prisma;

beforeEach(() => {
  vi.clearAllMocks();
  p.$transaction.mockImplementation(async (work: (tx: typeof p) => unknown) => work(p));
  p.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  p.clubScoringItem.findMany.mockResolvedValue([]);
  p.clubScoringItem.create.mockResolvedValue({ id: "item-1" });
  p.clubScoringItem.findFirst.mockResolvedValue({ id: "item-1", name: "Attendance", points: 5 });
  p.clubScoringItem.deleteMany.mockResolvedValue({ count: 1 });
  p.clubUnitScore.count.mockResolvedValue(0);
  p.clubUnitScore.deleteMany.mockResolvedValue({ count: 0 });
  p.clubUnitScore.upsert.mockResolvedValue({});
  p.$executeRaw.mockResolvedValue(1);
  p.clubMeetingNote.findFirst.mockResolvedValue({ id: "note-1", meetingDate: "2026-11-05" });
  p.clubUnit.findMany.mockResolvedValue([{ id: "u1" }, { id: "u2" }]);
});

describe("who can use it", () => {
  it("needs the director or deputy and the switch", async () => {
    expect(await clubUnitScoringAvailable("club-1", clubCapabilities("DIRECTOR"))).toBe(true);
    expect(p.clubOptionalFeature.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId_featureKey: { organizationId: "club-1", featureKey: "club-unit-scoring" } } }));
    expect(await clubUnitScoringAvailable("club-1", clubCapabilities("REGISTRAR"))).toBe(false);
    p.clubOptionalFeature.findUnique.mockResolvedValue(null);
    expect(await clubUnitScoringAvailable("club-1", clubCapabilities("DEPUTY"))).toBe(false);
  });

  it("loads nothing, and reads nothing else, for a role or a club that is not allowed", async () => {
    expect(await loadClubUnitScoring("club-1", clubCapabilities("REPORTER"), undefined, now)).toBeNull();
    p.clubOptionalFeature.findUnique.mockResolvedValue(null);
    expect(await loadClubUnitScoring("club-1", clubCapabilities("DIRECTOR"), undefined, now)).toBeNull();
    expect(p.clubUnit.findMany).not.toHaveBeenCalled();
    expect(p.clubUnitScore.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ["add", () => createClubScoringItem("club-1", { name: "Attendance", points: 5 }, actor)],
    ["change", () => updateClubScoringItem("club-1", "item-1", { points: 6 }, actor)],
    ["delete", () => deleteClubScoringItem("club-1", "item-1", actor)],
    ["save scores", () => saveClubMeetingScores("club-1", "note-1", { scores: [] }, actor)],
  ])("refuses to %s while the feature is off, writing nothing", async (_name, call) => {
    p.clubOptionalFeature.findUnique.mockResolvedValue(null);
    await expect(call()).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(p.clubScoringItem.create).not.toHaveBeenCalled();
    expect(p.clubUnitScore.upsert).not.toHaveBeenCalled();
    expect(p.clubUnitScore.deleteMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("concurrent writes", () => {
  it.each([
    ["add", () => createClubScoringItem("club-1", { name: "Attendance", points: 5 }, actor)],
    ["change", () => updateClubScoringItem("club-1", "item-1", { points: 6 }, actor)],
    ["delete", () => deleteClubScoringItem("club-1", "item-1", actor)],
    ["save scores", () => saveClubMeetingScores("club-1", "note-1", { scores: [] }, actor)],
  ])("takes the club's lock before it %s, so the limit, the names and points against scores are checked one writer at a time", async (_name, call) => {
    const order: string[] = [];
    p.$executeRaw.mockImplementation(async () => { order.push("lock"); return 1; });
    p.clubScoringItem.findMany.mockImplementation(async () => { order.push("read"); return [{ id: "i1", points: 5, name: "x", position: 0 }]; });
    p.clubScoringItem.findFirst.mockImplementation(async () => { order.push("read"); return { id: "item-1", name: "Attendance", points: 5 }; });
    p.clubMeetingNote.findFirst.mockImplementation(async () => { order.push("read"); return { id: "note-1", meetingDate: "2026-11-05" }; });
    await call();
    expect(order[0]).toBe("lock");
    expect(p.$executeRaw.mock.calls[0]![1]).toBe("club-unit-scoring:club-1");
  });
});

describe("the scoring items", () => {
  it("adds an item for this club, attributed and audited with ids and points only", async () => {
    await expect(createClubScoringItem("club-1", { name: "Brought Bible", points: 5 }, actor)).resolves.toEqual({ id: "item-1" });
    expect(p.clubScoringItem.create.mock.calls[0]![0].data).toMatchObject({ organizationId: "club-1", name: "Brought Bible", points: 5, createdByAccountId: "account-1" });
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_SCORING_ITEM_ADDED", entityType: "ClubScoringItem", entityId: "item-1" });
    expect(audit.metadata).toEqual({ organizationId: "club-1", points: 5, actorAttendeeAccountId: "account-1" });
    expect(JSON.stringify(audit)).not.toContain("Brought Bible");
  });

  it("attributes staff acting as the director to the user and marks a Clubs Administrator", async () => {
    await createClubScoringItem("club-1", { name: "Attendance", points: 5 }, staffActor);
    expect(p.clubScoringItem.create.mock.calls[0]![0].data).toMatchObject({ createdByUserId: "staff-1" });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ actorUserId: "staff-1", metadata: { actAsId: "act-1", actorRole: "CLUBS_ADMINISTRATOR" } });
  });

  it("refuses a name another item already has, in any case, and a full list", async () => {
    p.clubScoringItem.findMany.mockResolvedValue([{ name: "Attendance", position: 0 }]);
    await expect(createClubScoringItem("club-1", { name: "attendance", points: 5 }, actor)).rejects.toMatchObject({ code: "NAME_TAKEN" });
    p.clubScoringItem.findMany.mockResolvedValue(Array.from({ length: 20 }, (_, index) => ({ name: `Item ${index}`, position: index })));
    await expect(createClubScoringItem("club-1", { name: "One more", points: 5 }, actor)).rejects.toMatchObject({ code: "LIMIT_REACHED" });
    expect(p.clubScoringItem.create).not.toHaveBeenCalled();
  });

  it("refuses to lower points below a score already given, and to rename to another item's name", async () => {
    p.clubUnitScore.count.mockResolvedValue(2);
    await expect(updateClubScoringItem("club-1", "item-1", { points: 3 }, actor)).rejects.toMatchObject({ code: "POINTS_BELOW_AWARDED" });
    expect(p.clubUnitScore.count).toHaveBeenCalledWith({ where: { itemId: "item-1", organizationId: "club-1", points: { gt: 3 } } });
    p.clubScoringItem.findMany.mockResolvedValue([{ name: "Punctuality" }]);
    await expect(updateClubScoringItem("club-1", "item-1", { name: "punctuality" }, actor)).rejects.toMatchObject({ code: "NAME_TAKEN" });
    expect(p.clubScoringItem.update).not.toHaveBeenCalled();
  });

  it("changes an item and audits which fields changed, and writes nothing when nothing changed", async () => {
    await updateClubScoringItem("club-1", "item-1", { points: 8, name: "Attendance" }, actor);
    expect(p.clubScoringItem.update).toHaveBeenCalledWith({ where: { id: "item-1" }, data: { points: 8 } });
    expect(mocks.writeAuditLog.mock.calls[0]![0].metadata).toMatchObject({ changed: ["points"] });
    vi.clearAllMocks();
    p.clubScoringItem.findFirst.mockResolvedValue({ id: "item-1", name: "Attendance", points: 5 });
    p.clubOptionalFeature.findUnique.mockResolvedValue({ id: "f" });
    p.$transaction.mockImplementation(async (work: (tx: typeof p) => unknown) => work(p));
    await updateClubScoringItem("club-1", "item-1", { points: 5 }, actor);
    expect(p.clubScoringItem.update).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("answers not found for another club's item (looked up by club) on change and delete", async () => {
    p.clubScoringItem.findFirst.mockResolvedValue(null);
    await expect(updateClubScoringItem("club-1", "other", { points: 6 }, actor)).rejects.toMatchObject({ code: "ITEM_NOT_FOUND" });
    await expect(deleteClubScoringItem("club-1", "other", actor)).rejects.toMatchObject({ code: "ITEM_NOT_FOUND" });
    expect(p.clubScoringItem.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "other", organizationId: "club-1" } }));
  });

  it("deletes an item and counts the scores deleted with it in the audit", async () => {
    p.clubUnitScore.count.mockResolvedValue(7);
    await deleteClubScoringItem("club-1", "item-1", actor);
    expect(p.clubScoringItem.deleteMany).toHaveBeenCalledWith({ where: { id: "item-1", organizationId: "club-1" } });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_SCORING_ITEM_DELETED", metadata: { scoresDeleted: 7 } });
  });
});

describe("saving a meeting's scores", () => {
  beforeEach(() => {
    p.clubScoringItem.findMany.mockResolvedValue([{ id: "i1", points: 5 }, { id: "i2", points: 10 }]);
  });

  it("writes only the cells sent, never the whole meeting, audited with counts only", async () => {
    const result = await saveClubMeetingScores("club-1", "note-1", {
      scores: [
        { unitId: "u1", itemId: "i1", points: 5 },
        { unitId: "u1", itemId: "i2", points: 0 },
        { unitId: "u2", itemId: "i1", points: null },
      ],
    }, actor);
    expect(result).toEqual({ saved: 2, cleared: 1 });
    // A page open since before someone else scored another unit sends none of that unit's cells, so they stay.
    expect(p.clubUnitScore.deleteMany).toHaveBeenCalledTimes(1);
    expect(p.clubUnitScore.deleteMany).toHaveBeenCalledWith({ where: { organizationId: "club-1", meetingNoteId: "note-1", unitId: "u2", itemId: "i1" } });
    expect(p.clubUnitScore.upsert).toHaveBeenCalledTimes(2);
    expect(p.clubUnitScore.upsert.mock.calls[0]![0]).toMatchObject({
      where: { meetingNoteId_unitId_itemId: { meetingNoteId: "note-1", unitId: "u1", itemId: "i1" } },
      update: { points: 5, updatedByAccountId: "account-1" },
      create: { organizationId: "club-1", meetingNoteId: "note-1", unitId: "u1", itemId: "i1", points: 5 },
    });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_UNIT_SCORES_SAVED", entityId: "note-1", metadata: { organizationId: "club-1", scores: 2, cleared: 1, totalPoints: 5 } });
  });

  it("changes nothing and writes no audit entry for an empty save", async () => {
    await expect(saveClubMeetingScores("club-1", "note-1", { scores: [] }, actor)).resolves.toEqual({ saved: 0, cleared: 0 });
    expect(p.clubUnitScore.deleteMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("finds the meeting and the units by this club only, using the meeting's own club year", async () => {
    await saveClubMeetingScores("club-1", "note-1", { scores: [] }, actor);
    expect(p.clubMeetingNote.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "note-1", organizationId: "club-1" } }));
    expect(p.clubUnit.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "club-1", clubYear: "2026-27" } }));
    expect(p.clubScoringItem.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "club-1" } }));
  });

  it("refuses another club's meeting, unit or item, a score over the item's points and a repeated cell, writing nothing", async () => {
    p.clubMeetingNote.findFirst.mockResolvedValueOnce(null);
    await expect(saveClubMeetingScores("club-1", "other", { scores: [] }, actor)).rejects.toMatchObject({ code: "MEETING_NOT_FOUND" });
    await expect(saveClubMeetingScores("club-1", "note-1", { scores: [{ unitId: "elsewhere", itemId: "i1", points: 1 }] }, actor)).rejects.toMatchObject({ code: "UNIT_NOT_FOUND" });
    await expect(saveClubMeetingScores("club-1", "note-1", { scores: [{ unitId: "u1", itemId: "elsewhere", points: 1 }] }, actor)).rejects.toMatchObject({ code: "ITEM_NOT_FOUND" });
    await expect(saveClubMeetingScores("club-1", "note-1", { scores: [{ unitId: "u1", itemId: "i1", points: 6 }] }, actor)).rejects.toMatchObject({ code: "SCORE_TOO_HIGH" });
    await expect(saveClubMeetingScores("club-1", "note-1", { scores: [{ unitId: "u1", itemId: "i1", points: 1 }, { unitId: "u1", itemId: "i1", points: 2 }] }, actor)).rejects.toBeInstanceOf(ClubUnitScoringError);
    expect(p.clubUnitScore.deleteMany).not.toHaveBeenCalled();
    expect(p.clubUnitScore.upsert).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("the page and the tile", () => {
  it("builds rankings from this club year's scores and opens the selected, else latest, meeting", async () => {
    p.clubScoringItem.findMany.mockResolvedValue([{ id: "i1", name: "Attendance", points: 5 }, { id: "i2", name: "Punctuality", points: 5 }]);
    p.clubUnit.findMany.mockResolvedValue([{ id: "u2", name: "Blue Hawks" }, { id: "u1", name: "Alpha Eagles" }]);
    p.clubMeetingNote.findMany.mockResolvedValue([{ id: "n2", meetingDate: "2026-11-05" }, { id: "n1", meetingDate: "2026-10-29" }]);
    p.clubUnitScore.findMany.mockResolvedValue([
      { unitId: "u2", itemId: "i1", meetingNoteId: "n1", points: 5 },
      { unitId: "u2", itemId: "i2", meetingNoteId: "n2", points: 4 },
      { unitId: "u1", itemId: "i1", meetingNoteId: "n2", points: 3 },
    ]);
    const page = (await loadClubUnitScoring("club-1", clubCapabilities("DIRECTOR"), "n1", now))!;
    expect(page.clubYear).toBe("2026-27");
    expect(page.selectedMeetingId).toBe("n1");
    expect(page.scores).toEqual({ "u2:i1": 5 });
    expect(page.rankings.map((row) => [row.name, row.total, row.rank])).toEqual([["Blue Hawks", 9, 1], ["Alpha Eagles", 3, 2]]);
    expect(page.maxPerMeeting).toBe(10);
    expect(page.meetings).toEqual([{ id: "n2", meetingDate: "2026-11-05", scored: true }, { id: "n1", meetingDate: "2026-10-29", scored: true }]);
    const fallback = (await loadClubUnitScoring("club-1", clubCapabilities("DIRECTOR"), "someone-elses", now))!;
    expect(fallback.selectedMeetingId).toBe("n2");
    expect(p.clubUnitScore.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "club-1", unit: { clubYear: "2026-27" } }) }));
  });

  it("says whether Units is on, so the page links to the right place", async () => {
    p.clubScoringItem.findMany.mockResolvedValue([]);
    p.clubUnit.findMany.mockResolvedValue([]);
    p.clubMeetingNote.findMany.mockResolvedValue([]);
    p.clubUnitScore.findMany.mockResolvedValue([]);
    p.clubOptionalFeature.findUnique.mockImplementation(async ({ where }: { where: { organizationId_featureKey: { featureKey: string } } }) => (where.organizationId_featureKey.featureKey === "club-units" ? null : { id: "f" }));
    expect((await loadClubUnitScoring("club-1", clubCapabilities("DIRECTOR"), undefined, now))!.unitsOn).toBe(false);
    p.clubOptionalFeature.findUnique.mockResolvedValue({ id: "f" });
    expect((await loadClubUnitScoring("club-1", clubCapabilities("DIRECTOR"), undefined, now))!.unitsOn).toBe(true);
  });

  it("reads the tile's counts for this club only", async () => {
    p.clubScoringItem.count.mockResolvedValue(3);
    p.clubUnitScore.findMany.mockResolvedValue([{ meetingNoteId: "n1" }]);
    expect(await clubUnitScoringStatus("club-1", now)).toEqual({ items: 3, meetingsScored: 1 });
    expect(p.clubScoringItem.count).toHaveBeenCalledWith({ where: { organizationId: "club-1" } });
    // A meeting moved to another club year does not count for a unit of this one.
    expect(p.clubUnitScore.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ unit: { clubYear: "2026-27" } }) }));
  });

  it("counts the scores a meeting or a unit would take with it, for this club only, listing only those that have some", async () => {
    p.clubUnitScore.groupBy.mockResolvedValueOnce([{ meetingNoteId: "n1", _count: { _all: 6 } }]);
    expect(await scoreCountsByMeeting("club-1", ["n1", "n2"])).toEqual({ n1: 6 });
    expect(p.clubUnitScore.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "club-1", meetingNoteId: { in: ["n1", "n2"] } } }));
    p.clubUnitScore.groupBy.mockResolvedValueOnce([{ unitId: "u1", _count: { _all: 3 } }]);
    expect(await scoreCountsByUnit("club-1", ["u1"])).toEqual({ u1: 3 });
    expect(await scoreCountsByMeeting("club-1", [])).toEqual({});
  });
});

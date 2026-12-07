import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Requirement tracking for honors (#1689) against a mocked database: ticks, unticks, % complete, the sign-off rule, the switch and Mark honor complete. Synthetic data only. */

const mocks = vi.hoisted(() => {
  const prisma = {
    $transaction: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
    clubRosterMember: { findFirst: vi.fn() },
    honor: { findUnique: vi.fn() },
    requirementSet: { findFirst: vi.fn() },
    memberHonorEntry: { findFirst: vi.fn() },
    requirementProgress: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), delete: vi.fn() },
    guardianAuthority: { findMany: vi.fn() },
    attendeeAccount: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    userPersonLink: { findMany: vi.fn() },
    attendeeAccountPersonLink: { findMany: vi.fn() },
    householdMember: { findMany: vi.fn() },
  };
  return { prisma, writeAuditLog: vi.fn(), recordMemberHonorEntries: vi.fn(), lockPersonHonor: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/honors/member-honor-repository", () => ({ recordMemberHonorEntries: mocks.recordMemberHonorEntries }));
vi.mock("@/modules/honors/person-honor-lock", () => ({ lockPersonHonor: mocks.lockPersonHonor }));

import { setClubFeature } from "@/modules/club-features/repository";
import {
  RequirementProgressError,
  completeHonorFromRequirements,
  loadRequirementProgress,
  tickRequirement,
  untickRequirement,
} from "@/modules/requirement-progress/repository";

const now = new Date("2026-12-07T18:00:00.000Z");
const actor = { accountId: "account-leader" };
const lines = [
  { section: "", number: 1, label: "", text: "Name three kinds of knots." },
  { section: "", number: 1, label: "a", text: "A square knot." },
  { section: "", number: 2, label: "", text: "Tie each knot." },
];

function member(overrides: Record<string, unknown> = {}) {
  return {
    id: "member-1",
    personId: "person-kid",
    attendeeType: "YOUTH",
    person: { firstName: "Ada", lastName: "Sample", normalizedEmail: null },
    contact: null,
    guardians: [],
    parents: [],
    ...overrides,
  };
}
const row = (key: string, completedOn: string, requirementSetId = "set-1") => ({ requirementKey: key, requirementSetId, completedOn, note: "", signedOffByAccount: { displayName: "Dana Leader" }, signedOffByUser: null });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.createMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubOptionalFeature.deleteMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubRosterMember.findFirst.mockResolvedValue(member());
  mocks.prisma.honor.findUnique.mockResolvedValue({ id: "honor-1", name: "Knot Tying" });
  mocks.prisma.requirementSet.findFirst.mockResolvedValue({ id: "set-1", requirements: lines });
  mocks.prisma.memberHonorEntry.findFirst.mockResolvedValue({ status: "IN_PROGRESS" });
  mocks.prisma.requirementProgress.findMany.mockResolvedValue([]);
  mocks.prisma.requirementProgress.create.mockResolvedValue({ id: "progress-1" });
  mocks.prisma.requirementProgress.findUnique.mockResolvedValue(null);
  mocks.prisma.requirementProgress.update.mockResolvedValue({ id: "progress-1" });
  mocks.prisma.requirementProgress.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.guardianAuthority.findMany.mockResolvedValue([]);
  mocks.prisma.requirementProgress.delete.mockResolvedValue({});
  mocks.prisma.attendeeAccount.findUnique.mockResolvedValue({ email: "Dana@Example.test" });
  mocks.prisma.attendeeAccountPersonLink.findMany.mockResolvedValue([{ personId: "person-leader" }]);
  mocks.prisma.user.findUnique.mockResolvedValue({ email: "staff@example.test", attendeeAccountId: null });
  mocks.prisma.userPersonLink.findMany.mockResolvedValue([]);
  mocks.prisma.householdMember.findMany.mockResolvedValue([]);
});

describe("off by default", () => {
  it("refuses to load, tick, untick or complete while the club has not switched it on", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    const off = { code: "FEATURE_OFF" };
    await expect(loadRequirementProgress("club-1", "member-1", "honor-1", now)).rejects.toMatchObject(off);
    await expect(tickRequirement("club-1", "member-1", "honor-1", { requirementKey: "1", completedOn: "2026-12-01", note: "" }, actor, now)).rejects.toMatchObject(off);
    await expect(untickRequirement("club-1", "member-1", "honor-1", "1", actor, now)).rejects.toMatchObject(off);
    await expect(completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "" }, actor, now)).rejects.toMatchObject(off);
    expect(mocks.prisma.requirementProgress.create).not.toHaveBeenCalled();
    expect(mocks.prisma.requirementProgress.delete).not.toHaveBeenCalled();
    expect(mocks.recordMemberHonorEntries).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("switching it on", () => {
  it("is audited when switched on and off, and switching off keeps the ticks", async () => {
    await setClubFeature("club-1", "requirement-tracking", true, actor);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CLUB_FEATURE_ENABLED", entityId: "club-1", metadata: expect.objectContaining({ featureKey: "requirement-tracking", actorAttendeeAccountId: "account-leader" }) }),
      expect.anything(),
    );
    await setClubFeature("club-1", "requirement-tracking", false, actor);
    expect(mocks.writeAuditLog).toHaveBeenLastCalledWith(expect.objectContaining({ action: "CLUB_FEATURE_DISABLED" }), expect.anything());
    expect(mocks.prisma.requirementProgress.delete).not.toHaveBeenCalled();
  });
});

describe("reading progress and % complete", () => {
  it("shows each top-level requirement with its parts, who signed it, and the percent done", async () => {
    mocks.prisma.requirementProgress.findMany.mockResolvedValue([row("1", "2026-11-20")]);
    const view = await loadRequirementProgress("club-1", "member-1", "honor-1", now);
    expect(view.total).toBe(2);
    expect(view.done).toBe(1);
    expect(view.percent).toBe(50);
    expect(view.canComplete).toBe(false);
    expect(view.today).toBe("2026-12-07");
    const [first, second] = view.sections[0].items;
    expect(first.parts).toEqual([{ label: "a", depth: 1, text: "A square knot." }]);
    expect(first.tick).toEqual({ completedOn: "2026-11-20", note: "", signedOffBy: "Dana Leader" });
    expect(second.tick).toBeNull();
  });

  it("offers Mark honor complete only when the last requirement is ticked, dated the last tick", async () => {
    mocks.prisma.requirementProgress.findMany.mockResolvedValue([row("1", "2026-11-20"), row("2", "2026-12-02")]);
    const view = await loadRequirementProgress("club-1", "member-1", "honor-1", now);
    expect(view.percent).toBe(100);
    expect(view.canComplete).toBe(true);
    expect(view.suggestedCompletionDate).toBe("2026-12-02");
  });

  it("shows a tick made under earlier wording but does not count it", async () => {
    mocks.prisma.requirementProgress.findMany.mockResolvedValue([row("1", "2026-11-20", "set-0"), row("2", "2026-12-02")]);
    const view = await loadRequirementProgress("club-1", "member-1", "honor-1", now);
    const [first] = view.sections[0].items;
    expect(first.tick).toBeNull();
    expect(first.earlierTick).toEqual({ completedOn: "2026-11-20", signedOffBy: "Dana Leader" });
    expect(view.done).toBe(1);
    expect(view.canComplete).toBe(false);
  });

  it("does not offer it for an honor that is already completed", async () => {
    mocks.prisma.requirementProgress.findMany.mockResolvedValue([row("1", "2026-11-20"), row("2", "2026-12-02")]);
    mocks.prisma.memberHonorEntry.findFirst.mockResolvedValue({ status: "COMPLETED" });
    expect((await loadRequirementProgress("club-1", "member-1", "honor-1", now)).canComplete).toBe(false);
  });

  it("only reads this club's roster members", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue(null);
    await expect(loadRequirementProgress("club-2", "member-1", "honor-1", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(mocks.prisma.clubRosterMember.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "club-2", id: "member-1" }) }));
  });
});

describe("ticking", () => {
  const input = { requirementKey: "1", completedOn: "2026-12-01", note: " Did it at the campout " };

  it("saves the tick signed by the signed-in leader and writes an audit entry with ids only", async () => {
    await tickRequirement("club-1", "member-1", "honor-1", input, actor, now);
    expect(mocks.prisma.requirementProgress.create).toHaveBeenCalledWith({
      data: {
        organizationId: "club-1", personId: "person-kid", kind: "HONOR", subjectId: "honor-1", requirementKey: "1",
        requirementSetId: "set-1", completedOn: "2026-12-01", note: "Did it at the campout", signedOffByAccountId: "account-leader",
      },
      select: { id: true },
    });
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "REQUIREMENT_TICKED", entityType: "RequirementProgress", entityId: "progress-1" });
    expect(audit.metadata).toEqual({ organizationId: "club-1", memberId: "member-1", honorId: "honor-1", requirementKey: "1", actorAttendeeAccountId: "account-leader" });
    expect(JSON.stringify(audit)).not.toMatch(/Ada|Sample|campout/);
  });

  it("signs a staff act-as director's tick with the staff user", async () => {
    await tickRequirement("club-1", "member-1", "honor-1", input, { userId: "user-1", actAsId: "act-1" }, now);
    expect(mocks.prisma.requirementProgress.create.mock.calls[0][0].data).toMatchObject({ signedOffByUserId: "user-1" });
    expect(mocks.prisma.requirementProgress.create.mock.calls[0][0].data).not.toHaveProperty("signedOffByAccountId");
    expect(mocks.writeAuditLog.mock.calls[0][0]).toMatchObject({ actorUserId: "user-1", metadata: expect.objectContaining({ actAsId: "act-1" }) });
  });

  it("refuses a future date, an unknown requirement, an honor not in progress and a second tick", async () => {
    await expect(tickRequirement("club-1", "member-1", "honor-1", { ...input, completedOn: "2026-12-08" }, actor, now)).rejects.toMatchObject({ code: "INVALID" });
    await expect(tickRequirement("club-1", "member-1", "honor-1", { ...input, requirementKey: "9" }, actor, now)).rejects.toMatchObject({ code: "REQUIREMENT_NOT_FOUND" });
    mocks.prisma.memberHonorEntry.findFirst.mockResolvedValueOnce({ status: "COMPLETED" });
    await expect(tickRequirement("club-1", "member-1", "honor-1", input, actor, now)).rejects.toMatchObject({ code: "NOT_IN_PROGRESS" });
    mocks.prisma.memberHonorEntry.findFirst.mockResolvedValueOnce(null);
    await expect(tickRequirement("club-1", "member-1", "honor-1", input, actor, now)).rejects.toMatchObject({ code: "NOT_IN_PROGRESS" });
    mocks.prisma.requirementProgress.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" }));
    await expect(tickRequirement("club-1", "member-1", "honor-1", input, actor, now)).rejects.toMatchObject({ code: "ALREADY_TICKED" });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("lets the leader tick again over a tick from earlier wording, replacing it", async () => {
    mocks.prisma.requirementProgress.findUnique.mockResolvedValueOnce({ id: "progress-1", requirementSetId: "set-0" });
    await tickRequirement("club-1", "member-1", "honor-1", input, actor, now);
    expect(mocks.prisma.requirementProgress.create).not.toHaveBeenCalled();
    expect(mocks.prisma.requirementProgress.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "progress-1" }), data: expect.objectContaining({ requirementSetId: "set-1", completedOn: "2026-12-01", signedOffByAccountId: "account-leader" }) }));
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "REQUIREMENT_TICKED", entityId: "progress-1" }), expect.anything());
  });

  it("still refuses a second tick under the current wording", async () => {
    mocks.prisma.requirementProgress.findUnique.mockResolvedValueOnce({ id: "progress-1", requirementSetId: "set-1" });
    await expect(tickRequirement("club-1", "member-1", "honor-1", input, actor, now)).rejects.toMatchObject({ code: "ALREADY_TICKED" });
  });

  it("says plainly that a honor with no requirements on file can't be tracked", async () => {
    mocks.prisma.requirementSet.findFirst.mockResolvedValue(null);
    await expect(tickRequirement("club-1", "member-1", "honor-1", input, actor, now)).rejects.toMatchObject({ code: "NO_REQUIREMENTS" });
  });
});

describe("not your own, not your own child's", () => {
  const input = { requirementKey: "1", completedOn: "2026-12-01", note: "" };

  it("refuses a leader signing off their own requirement", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue(member({ personId: "person-leader", attendeeType: "ADULT" }));
    const error = await tickRequirement("club-1", "member-1", "honor-1", input, actor, now).catch((caught) => caught);
    expect(error).toBeInstanceOf(RequirementProgressError);
    expect(error).toMatchObject({ code: "SIGN_OFF_REFUSED", message: expect.stringMatching(/your own requirements/) });
    expect(mocks.prisma.requirementProgress.create).not.toHaveBeenCalled();
  });

  it("refuses by email when the roster person was never linked to the leader's account", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue(member({ person: { firstName: "Dana", lastName: "Leader", normalizedEmail: "dana@example.test" } }));
    await expect(tickRequirement("club-1", "member-1", "honor-1", input, actor, now)).rejects.toMatchObject({ code: "SIGN_OFF_REFUSED" });
  });

  it("refuses a child in the leader's household", async () => {
    mocks.prisma.householdMember.findMany
      .mockResolvedValueOnce([{ householdId: "household-1" }])
      .mockResolvedValueOnce([{ personId: "person-leader" }]);
    const error = await tickRequirement("club-1", "member-1", "honor-1", input, actor, now).catch((caught) => caught);
    expect(error).toMatchObject({ code: "SIGN_OFF_REFUSED", message: expect.stringMatching(/someone in your household/) });
  });

  it("refuses a youth whose parent contact is the leader's email, saying it is their own child", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue(member({ parents: [{ email: "DANA@example.test" }] }));
    await expect(tickRequirement("club-1", "member-1", "honor-1", input, actor, now)).rejects.toMatchObject({ code: "SIGN_OFF_REFUSED", message: expect.stringMatching(/own child/) });
  });

  it("refuses a leader who declared guardian authority for the member", async () => {
    mocks.prisma.guardianAuthority.findMany.mockResolvedValue([{ adultPersonId: "person-leader" }]);
    await expect(tickRequirement("club-1", "member-1", "honor-1", input, actor, now)).rejects.toMatchObject({ code: "SIGN_OFF_REFUSED", message: expect.stringMatching(/own child/) });
    expect(mocks.prisma.guardianAuthority.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ minorPersonId: "person-kid", state: "ACTIVE" }) }));
  });

  it("applies the same rule to unticking", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue(member({ personId: "person-leader", attendeeType: "ADULT" }));
    await expect(untickRequirement("club-1", "member-1", "honor-1", "1", actor, now)).rejects.toMatchObject({ code: "SIGN_OFF_REFUSED" });
    expect(mocks.prisma.requirementProgress.delete).not.toHaveBeenCalled();
  });

  it("checks a staff act-as login by its own linked person", async () => {
    mocks.prisma.userPersonLink.findMany.mockResolvedValue([{ personId: "person-kid" }]);
    await expect(tickRequirement("club-1", "member-1", "honor-1", input, { userId: "user-1", actAsId: "act-1" }, now)).rejects.toMatchObject({ code: "SIGN_OFF_REFUSED" });
  });
});

describe("unticking", () => {
  beforeEach(() => { mocks.prisma.requirementProgress.findUnique.mockResolvedValue({ id: "progress-1" }); });

  it("deletes the row and writes an audit entry with ids only", async () => {
    await untickRequirement("club-1", "member-1", "honor-1", "1", actor, now);
    expect(mocks.prisma.requirementProgress.delete).toHaveBeenCalledWith({ where: { id: "progress-1" } });
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "REQUIREMENT_UNTICKED", entityId: "progress-1" });
    expect(audit.metadata).toEqual({ organizationId: "club-1", memberId: "member-1", honorId: "honor-1", requirementKey: "1", actorAttendeeAccountId: "account-leader" });
    expect(JSON.stringify(audit)).not.toMatch(/Ada|Sample/);
  });

  it("refuses a requirement that isn't ticked, and one on a completed honor", async () => {
    mocks.prisma.requirementProgress.findUnique.mockResolvedValueOnce(null);
    await expect(untickRequirement("club-1", "member-1", "honor-1", "1", actor, now)).rejects.toMatchObject({ code: "NOT_TICKED" });
    mocks.prisma.memberHonorEntry.findFirst.mockResolvedValueOnce({ status: "COMPLETED" });
    await expect(untickRequirement("club-1", "member-1", "honor-1", "1", actor, now)).rejects.toMatchObject({ code: "NOT_IN_PROGRESS" });
    expect(mocks.prisma.requirementProgress.delete).not.toHaveBeenCalled();
  });
});

describe("Mark honor complete", () => {
  const allTicked = [row("1", "2026-11-20"), row("2", "2026-12-02")];

  it("writes exactly one honor entry through the existing path, dated the last tick", async () => {
    mocks.prisma.requirementProgress.findMany.mockResolvedValue(allTicked);
    await completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "" }, actor, now);
    expect(mocks.recordMemberHonorEntries).toHaveBeenCalledTimes(1);
    expect(mocks.recordMemberHonorEntries).toHaveBeenCalledWith("club-1", ["member-1"], { honorId: "honor-1", status: "COMPLETED", completionDate: "2026-12-02", note: "" }, actor, now, { beforeWrite: expect.any(Function) });
  });

  it("uses the date the leader chose, unless it is in the future", async () => {
    mocks.prisma.requirementProgress.findMany.mockResolvedValue(allTicked);
    await completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "2026-12-05" }, actor, now);
    expect(mocks.recordMemberHonorEntries.mock.calls[0][2]).toMatchObject({ completionDate: "2026-12-05" });
    await expect(completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "2026-12-09" }, actor, now)).rejects.toMatchObject({ code: "INVALID" });
    expect(mocks.recordMemberHonorEntries).toHaveBeenCalledTimes(1);
  });

  it("is refused until every requirement is ticked, and for an honor not in progress", async () => {
    mocks.prisma.requirementProgress.findMany.mockResolvedValue([row("1", "2026-11-20")]);
    await expect(completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "" }, actor, now)).rejects.toMatchObject({ code: "NOT_FINISHED" });
    mocks.prisma.requirementProgress.findMany.mockResolvedValue(allTicked);
    mocks.prisma.memberHonorEntry.findFirst.mockResolvedValue({ status: "COMPLETED" });
    await expect(completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "" }, actor, now)).rejects.toMatchObject({ code: "NOT_IN_PROGRESS" });
    expect(mocks.recordMemberHonorEntries).not.toHaveBeenCalled();
  });

  it("refuses a leader completing their own honor, before anything is written", async () => {
    mocks.prisma.requirementProgress.findMany.mockResolvedValue(allTicked);
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue(member({ personId: "person-leader", attendeeType: "ADULT" }));
    await expect(completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "" }, actor, now)).rejects.toMatchObject({ code: "SIGN_OFF_REFUSED" });
    expect(mocks.recordMemberHonorEntries).not.toHaveBeenCalled();
  });

  it("refuses a completion date earlier than the last tick", async () => {
    mocks.prisma.requirementProgress.findMany.mockResolvedValue(allTicked);
    mocks.recordMemberHonorEntries.mockImplementation(async (_o, _m, _i, _a, _n, options) => { await options.beforeWrite(mocks.prisma, "person-kid"); });
    await expect(completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "2026-12-01" }, actor, now)).rejects.toMatchObject({ code: "INVALID", message: expect.stringMatching(/2026-12-02/) });
  });

  describe("double submit and an untick race", () => {
    // The write's own transaction re-checks, under the lock: the stand-in runs the hook like the real one does.
    let written = 0;
    beforeEach(() => {
      written = 0;
      mocks.recordMemberHonorEntries.mockImplementation(async (_o, _m, _i, _a, _n, options) => {
        await options.beforeWrite(mocks.prisma, "person-kid");
        written += 1;
      });
    });

    it("writes one entry for two submits: the second finds the honor already completed", async () => {
      mocks.prisma.requirementProgress.findMany.mockResolvedValue(allTicked);
      const first = await completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "" }, actor, now).then(() => "ok", (e) => e);
      // The second submit passed its first look (in progress) but, by the time it holds the lock, the first has completed.
      mocks.prisma.memberHonorEntry.findFirst.mockResolvedValueOnce({ status: "IN_PROGRESS" }).mockResolvedValue({ status: "COMPLETED" });
      const second = await completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "" }, actor, now).catch((e) => e);
      expect(first).toBe("ok");
      expect(second).toMatchObject({ code: "NOT_IN_PROGRESS" });
      expect(written).toBe(1);
    });

    it("writes nothing when a requirement is unticked after the first look", async () => {
      mocks.prisma.requirementProgress.findMany.mockResolvedValueOnce(allTicked).mockResolvedValueOnce([row("1", "2026-11-20")]);
      await expect(completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "" }, actor, now)).rejects.toMatchObject({ code: "NOT_FINISHED" });
      expect(written).toBe(0);
    });

    it("does not count ticks from earlier wording at the moment of writing", async () => {
      mocks.prisma.requirementProgress.findMany.mockResolvedValueOnce(allTicked).mockResolvedValueOnce([row("1", "2026-11-20", "set-0"), row("2", "2026-12-02")]);
      await expect(completeHonorFromRequirements("club-1", "member-1", "honor-1", { completionDate: "" }, actor, now)).rejects.toMatchObject({ code: "NOT_FINISHED" });
      expect(written).toBe(0);
    });
  });
});

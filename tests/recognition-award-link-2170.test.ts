import { beforeEach, describe, expect, it, vi } from "vitest";

/** #2170: a recognition can be linked to one earned award; marking records it for the member, undo takes it back while still needed. Synthetic data only. */

const m = vi.hoisted(() => ({
  tag: { id: "tag-1", honorId: null as string | null, earnedAwardId: "award-1" as string | null, name: "Memory verses", isActive: true, recognitionItem: "PIN", orderItemId: null as string | null },
  attendee: { personId: "person-1", event: { startsAt: new Date("2027-03-06T15:00:00Z") }, registration: { clubRegistration: { organizationId: "club-a" } } },
  active: null as null | { id: string; honorEntryId?: string | null; awardNeedId: string | null; appliedByAttendeeAccountId?: string | null },
  recordRecognitionAward: vi.fn(),
  withdrawRecognitionAward: vi.fn(),
  recordMemberHonorEntries: vi.fn(),
  applyAttendeeTag: vi.fn(),
  removeAttendeeTag: vi.fn(),
  assignmentUpdate: vi.fn(),
  tagUpdate: vi.fn(),
  itemFindFirst: vi.fn(),
  awardFindFirst: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: async () => true }));
vi.mock("@/modules/event-modules/scoped-toggle", () => ({ assertScopedToggleAllowed: async () => undefined, loadScopedToolEvent: async () => ({}) }));
vi.mock("@/modules/tags/repository", () => ({
  applyAttendeeTag: m.applyAttendeeTag,
  removeAttendeeTag: m.removeAttendeeTag,
  TagConfigurationError: class TagConfigurationError extends Error { constructor(public code: string, message: string) { super(message); } },
}));
vi.mock("@/modules/honors/member-honor-repository", () => ({
  MemberHonorError: class MemberHonorError extends Error { constructor(public code: string, message: string) { super(message); } },
  recordMemberHonorEntries: m.recordMemberHonorEntries,
  removeMemberHonorEntry: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/modules/earned-awards/order-source", () => ({ recordRecognitionAward: m.recordRecognitionAward, withdrawRecognitionAward: m.withdrawRecognitionAward }));
vi.mock("@/lib/prisma", () => {
  const client = {
    eventTag: {
      findFirst: async (args: { where: { id?: string } }) => (args.where.id === m.tag.id ? m.tag : null),
      update: m.tagUpdate,
    },
    clubSupplyItem: { findFirst: async (args: { where: { section?: unknown } }) => (args.where.section ? m.awardFindFirst(args) : m.itemFindFirst(args)) },
    honor: { findFirst: async () => ({ id: "honor-1" }) },
    registrationAttendee: { findFirst: async () => ({ id: "att-1", ...m.attendee }) },
    clubRosterMember: { findFirst: async () => ({ id: "member-1" }) },
    attendeeTagAssignment: { findFirst: async () => m.active, update: m.assignmentUpdate },
    auditLog: { create: vi.fn() },
    $transaction: async (run: (tx: unknown) => unknown) => run(client),
  };
  return { getPrisma: () => client };
});

import { markRecognition, undoRecognition, updateRecognition, RecognitionError, type RecognitionActor } from "@/modules/recognitions/repository";

const staff: RecognitionActor = { kind: "staff", userId: "staff-1" };
const coordinator: RecognitionActor = { kind: "area-coordinator", accountId: "acct-1", clubKinds: ["PATHFINDER"] as never };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-03-07T12:00:00Z"));
  Object.values(m).forEach((value) => { if (typeof value === "function" && "mockReset" in value) (value as { mockReset: () => void }).mockReset(); });
  m.tag.honorId = null;
  m.tag.earnedAwardId = "award-1";
  m.active = null;
  m.applyAttendeeTag.mockResolvedValue({ id: "assign-1" });
  m.recordRecognitionAward.mockResolvedValue("need-1");
  m.withdrawRecognitionAward.mockResolvedValue("removed");
  m.recordMemberHonorEntries.mockResolvedValue([{ memberId: "member-1", entryId: "entry-1" }]);
  m.itemFindFirst.mockResolvedValue({ id: "item-1" });
  m.awardFindFirst.mockResolvedValue({ id: "award-1" });
});

describe("marking a recognition linked to an earned award", () => {
  it("records the award through the earned awards module for the club the person registered with", async () => {
    const result = await markRecognition("event-1", "att-1", "tag-1", staff);
    expect(result).toEqual({ honorRecorded: false, awardRecorded: true });
    expect(m.recordRecognitionAward).toHaveBeenCalledWith("club-a", { personId: "person-1", itemId: "award-1", assignmentId: "assign-1", sourceDate: "2027-03-06" }, { userId: "staff-1" }, expect.any(Function), expect.any(Date));
  });

  it("names the need on the mark inside the same transaction", async () => {
    await markRecognition("event-1", "att-1", "tag-1", staff);
    const link = m.recordRecognitionAward.mock.calls[0]?.[3] as (tx: unknown, id: string) => Promise<void>;
    const tx = { attendeeTagAssignment: { update: vi.fn() } };
    await link(tx, "need-1");
    expect(tx.attendeeTagAssignment.update).toHaveBeenCalledWith({ where: { id: "assign-1" }, data: { awardNeedId: "need-1" } });
  });

  it("records nothing and keeps the old answer when no award is linked", async () => {
    m.tag.earnedAwardId = null;
    expect(await markRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honorRecorded: false });
    expect(m.recordRecognitionAward).not.toHaveBeenCalled();
  });

  it("does not record it again when the person is already marked", async () => {
    m.active = { id: "assign-1", awardNeedId: "need-1" };
    expect(await markRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honorRecorded: false, awardRecorded: false });
    expect(m.recordRecognitionAward).not.toHaveBeenCalled();
  });

  it("reports not recorded when the person is not an active member or already has it open", async () => {
    m.recordRecognitionAward.mockResolvedValue(null);
    expect((await markRecognition("event-1", "att-1", "tag-1", staff)).awardRecorded).toBe(false);
  });

  it("answers 409 when the award write fails after the mark is saved, and the same tap again records it", async () => {
    m.recordRecognitionAward.mockRejectedValueOnce(new Error("database unavailable"));
    m.active = { id: "assign-1", awardNeedId: null };
    await expect(markRecognition("event-1", "att-1", "tag-1", staff)).rejects.toMatchObject({ code: "AWARD_NOT_RECORDED", message: "Marked, but the earned award was not recorded. Try again." });
    expect(m.applyAttendeeTag).toHaveBeenCalled();
    expect(await markRecognition("event-1", "att-1", "tag-1", staff)).toMatchObject({ awardRecorded: true });
  });

  it("records the honor and the award together when both are linked", async () => {
    m.tag.honorId = "honor-1";
    expect(await markRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honorRecorded: true, awardRecorded: true });
    expect(m.recordMemberHonorEntries).toHaveBeenCalledTimes(1);
    expect(m.recordRecognitionAward).toHaveBeenCalledTimes(1);
  });

  it("an Area Coordinator's mark records under their own account, not a staff user", async () => {
    await markRecognition("event-1", "att-1", "tag-1", coordinator);
    expect(m.recordRecognitionAward.mock.calls[0]?.[2]).toEqual({ accountId: "acct-1" });
  });
});

describe("undoing a recognition linked to an earned award", () => {
  it("takes back the need the mark recorded", async () => {
    m.active = { id: "assign-1", honorEntryId: null, awardNeedId: "need-1" };
    expect(await undoRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honor: "none", award: "removed" });
    expect(m.withdrawRecognitionAward).toHaveBeenCalledWith({ needId: "need-1", assignmentId: "assign-1" }, { userId: "staff-1" });
  });

  it("reports a need already ordered or handed out as kept", async () => {
    m.active = { id: "assign-1", honorEntryId: null, awardNeedId: "need-1" };
    m.withdrawRecognitionAward.mockResolvedValue("kept");
    expect(await undoRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honor: "none", award: "kept" });
    expect(m.removeAttendeeTag).toHaveBeenCalled();
  });

  it("looks the need up by the mark's key when its link was cleared, and says nothing when there is none", async () => {
    m.active = { id: "assign-1", honorEntryId: null, awardNeedId: null };
    m.withdrawRecognitionAward.mockResolvedValue("none");
    expect(await undoRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honor: "none" });
    expect(m.withdrawRecognitionAward).toHaveBeenCalledWith({ needId: null, assignmentId: "assign-1" }, { userId: "staff-1" });
  });

  it("withdraws a need found only by the mark's key", async () => {
    m.active = { id: "assign-1", honorEntryId: null, awardNeedId: null };
    expect(await undoRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honor: "none", award: "removed" });
  });

  it("an Area Coordinator cannot undo a mark someone else made, so its award is untouched", async () => {
    m.active = { id: "assign-1", awardNeedId: "need-1", appliedByAttendeeAccountId: "acct-other" };
    await expect(undoRecognition("event-1", "att-1", "tag-1", coordinator)).rejects.toBeInstanceOf(RecognitionError);
    expect(m.removeAttendeeTag).not.toHaveBeenCalled();
    expect(m.withdrawRecognitionAward).not.toHaveBeenCalled();
  });
});

describe("who may set the earned award link", () => {
  it("refuses an Area Coordinator, which changes nothing", async () => {
    await expect(updateRecognition("event-1", "tag-1", coordinator, { earnedAwardId: "award-1" })).rejects.toBeInstanceOf(RecognitionError);
    expect(m.tagUpdate).not.toHaveBeenCalled();
  });

  it("lets staff choose an award, and changes only that column (no backfill of earlier marks)", async () => {
    m.tag.earnedAwardId = null;
    m.tagUpdate.mockResolvedValue({ ...m.tag, earnedAwardId: "award-2" });
    const result = await updateRecognition("event-1", "tag-1", staff, { earnedAwardId: "award-2" });
    expect(result).toMatchObject({ earnedAwardId: "award-2" });
    expect(m.tagUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { earnedAwardId: "award-2" } }));
    expect(m.assignmentUpdate).not.toHaveBeenCalled();
    expect(m.recordRecognitionAward).not.toHaveBeenCalled();
  });

  it("refuses an item that is not an active earned-award item", async () => {
    m.tag.earnedAwardId = null;
    m.awardFindFirst.mockResolvedValue(null);
    await expect(updateRecognition("event-1", "tag-1", staff, { earnedAwardId: "item-x" })).rejects.toMatchObject({ code: "LINK_NOT_ALLOWED" });
    expect(m.tagUpdate).not.toHaveBeenCalled();
  });

  it("refuses the same item as the earned award and the supply item, whichever is being changed", async () => {
    m.tag.earnedAwardId = null;
    m.tag.orderItemId = "same-1";
    await expect(updateRecognition("event-1", "tag-1", staff, { earnedAwardId: "same-1" })).rejects.toMatchObject({ code: "LINK_NOT_ALLOWED" });
    m.tag.earnedAwardId = "same-2";
    m.tag.orderItemId = null;
    await expect(updateRecognition("event-1", "tag-1", staff, { orderItemId: "same-2" })).rejects.toMatchObject({ code: "LINK_NOT_ALLOWED" });
    expect(m.tagUpdate).not.toHaveBeenCalled();
  });

  it("unlinks with null", async () => {
    m.tagUpdate.mockResolvedValue({ ...m.tag, earnedAwardId: null });
    await updateRecognition("event-1", "tag-1", staff, { earnedAwardId: null });
    expect(m.tagUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { earnedAwardId: null } }));
  });
});

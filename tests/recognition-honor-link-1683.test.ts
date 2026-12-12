import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1683: a recognition can be linked to one honor; marking records it through the honors path, undo takes it back if still plain. Synthetic data only. */

const m = vi.hoisted(() => ({
  tag: { id: "tag-1", honorId: "honor-1" as string | null, name: "Bible reading", isActive: true, recognitionItem: "PATCH", orderItemId: null as string | null },
  attendee: { personId: "person-1", event: { startsAt: new Date("2027-03-06T15:00:00Z") }, registration: { clubRegistration: { organizationId: "club-a" } } },
  rosterMember: { id: "member-1" } as { id: string } | null,
  entries: [] as Array<{ status: string; void: unknown }>,
  active: null as null | { id: string; honorEntryId: string | null; appliedByAttendeeAccountId?: string | null },
  recordMemberHonorEntries: vi.fn(),
  removeMemberHonorEntry: vi.fn(),
  applyAttendeeTag: vi.fn(),
  removeAttendeeTag: vi.fn(),
  assignmentUpdate: vi.fn(),
  writeAuditLog: vi.fn(),
  tagUpdate: vi.fn(),
  itemFindFirst: vi.fn(),
  honorFindFirst: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: m.writeAuditLog }));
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
  removeMemberHonorEntry: m.removeMemberHonorEntry,
}));
vi.mock("@/lib/prisma", () => {
  const client = {
    eventTag: {
      findFirst: async (args: { where: { id?: string } }) => (args.where.id === m.tag.id ? m.tag : null),
      update: m.tagUpdate,
    },
    clubSupplyItem: { findFirst: m.itemFindFirst },
    honor: { findFirst: m.honorFindFirst },
    registrationAttendee: { findFirst: async () => ({ id: "att-1", ...m.attendee }) },
    clubRosterMember: { findFirst: async () => m.rosterMember },
    memberHonorEntry: {
      findMany: async () => m.entries,
      findUnique: async () => ({ personId: "person-1", organizationId: "club-a" }),
    },
    clubOrderNeed: { findUnique: async () => null },
    attendeeTagAssignment: { findFirst: async () => m.active, update: m.assignmentUpdate },
    auditLog: { create: vi.fn() },
    $transaction: async (run: (tx: unknown) => unknown) => run(client),
  };
  return { getPrisma: () => client };
});

import { markRecognition, undoRecognition, updateRecognition, RecognitionError, type RecognitionActor } from "@/modules/recognitions/repository";
import { MemberHonorError } from "@/modules/honors/member-honor-repository";

const staff: RecognitionActor = { kind: "staff", userId: "staff-1" };
const coordinator: RecognitionActor = { kind: "area-coordinator", accountId: "acct-1", clubKinds: ["PATHFINDER"] as never };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-03-07T12:00:00Z"));
  Object.values(m).forEach((value) => { if (typeof value === "function" && "mockReset" in value) (value as { mockReset: () => void }).mockReset(); });
  m.tag.honorId = "honor-1";
  m.rosterMember = { id: "member-1" };
  m.entries = [];
  m.active = null;
  m.applyAttendeeTag.mockResolvedValue({ id: "assign-1" });
  m.recordMemberHonorEntries.mockResolvedValue([{ memberId: "member-1", entryId: "entry-1" }]);
  m.removeMemberHonorEntry.mockResolvedValue({ withdrawnRequests: 0 });
  m.itemFindFirst.mockResolvedValue({ id: "item-1" });
  m.honorFindFirst.mockResolvedValue({ id: "honor-1" });
});

describe("marking a recognition linked to an honor", () => {
  it("records the honor as completed through the honors path and names the entry on the mark", async () => {
    const result = await markRecognition("event-1", "att-1", "tag-1", staff);
    expect(result).toEqual({ honorRecorded: true });
    expect(m.recordMemberHonorEntries).toHaveBeenCalledWith("club-a", ["member-1"], { honorId: "honor-1", status: "COMPLETED", completionDate: "2027-03-06", note: "" }, { userId: "staff-1" }, expect.any(Date), { skipIfHeld: true });
    expect(m.assignmentUpdate).toHaveBeenCalledWith({ where: { id: "assign-1" }, data: { honorEntryId: "entry-1" } });
    expect(m.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "RECOGNITION_HONOR_RECORDED", eventId: "event-1" }));
  });

  it("records nothing and changes nothing when the recognition has no honor linked", async () => {
    m.tag.honorId = null;
    expect(await markRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honorRecorded: false });
    expect(m.recordMemberHonorEntries).not.toHaveBeenCalled();
  });

  it("does not record it again when the person is already marked", async () => {
    m.active = { id: "assign-1", honorEntryId: "entry-1" };
    expect(await markRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honorRecorded: false });
    expect(m.recordMemberHonorEntries).not.toHaveBeenCalled();
  });

  it("records nothing for a person who is not an active member", async () => {
    m.rosterMember = null;
    expect((await markRecognition("event-1", "att-1", "tag-1", staff)).honorRecorded).toBe(false);
    expect(m.recordMemberHonorEntries).not.toHaveBeenCalled();
  });

  it("leaves the check for an honor already held to the honors path, under its per-person lock", async () => {
    m.recordMemberHonorEntries.mockResolvedValue([]);
    expect((await markRecognition("event-1", "att-1", "tag-1", staff)).honorRecorded).toBe(false);
    expect(m.recordMemberHonorEntries.mock.calls[0]?.[5]).toEqual({ skipIfHeld: true });
    expect(m.assignmentUpdate).not.toHaveBeenCalled();
  });

  it("answers 409 when the honor write fails after the mark is saved, and the same tap again records it", async () => {
    m.recordMemberHonorEntries.mockRejectedValueOnce(new MemberHonorError("ENTRY_INVALID", "bad"));
    m.active = { id: "assign-1", honorEntryId: null };
    await expect(markRecognition("event-1", "att-1", "tag-1", staff)).rejects.toMatchObject({ code: "HONOR_NOT_RECORDED", message: "Marked, but the honor was not recorded. Try again." });
    expect(m.applyAttendeeTag).toHaveBeenCalled();
    expect(await markRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honorRecorded: true });
    expect(m.assignmentUpdate).toHaveBeenCalledWith({ where: { id: "assign-1" }, data: { honorEntryId: "entry-1" } });
  });

  it("an Area Coordinator's mark records under their own account, not a staff user", async () => {
    await markRecognition("event-1", "att-1", "tag-1", coordinator);
    expect(m.recordMemberHonorEntries.mock.calls[0]?.[3]).toEqual({ accountId: "acct-1" });
  });
});

describe("undoing a recognition linked to an honor", () => {
  it("removes the entry the mark recorded", async () => {
    m.active = { id: "assign-1", honorEntryId: "entry-1" };
    expect(await undoRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honor: "removed" });
    // restoreSuperseded: the club's own in-progress entry the completion replaced comes back (tests/member-honor-repository.test.ts).
    expect(m.removeMemberHonorEntry).toHaveBeenCalledWith("club-a", "member-1", "entry-1", { userId: "staff-1" }, { restoreSuperseded: true });
  });

  it("keeps an entry that is already in use (certificate, weekend completion or ordered patch) and says so in the audit", async () => {
    m.active = { id: "assign-1", honorEntryId: "entry-1" };
    m.removeMemberHonorEntry.mockRejectedValue(new MemberHonorError("ENTRY_NOT_REMOVABLE", "in use"));
    expect(await undoRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honor: "kept" });
    expect(m.removeAttendeeTag).toHaveBeenCalled();
    expect(m.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "RECOGNITION_HONOR_KEPT" }));
  });

  it("touches no honor when the mark recorded none", async () => {
    m.active = { id: "assign-1", honorEntryId: null };
    expect(await undoRecognition("event-1", "att-1", "tag-1", staff)).toEqual({ honor: "none" });
    expect(m.removeMemberHonorEntry).not.toHaveBeenCalled();
  });

  it("an Area Coordinator cannot undo a mark someone else made, so its honor is untouched", async () => {
    m.active = { id: "assign-1", honorEntryId: "entry-1", appliedByAttendeeAccountId: "acct-other" };
    await expect(undoRecognition("event-1", "att-1", "tag-1", coordinator)).rejects.toBeInstanceOf(RecognitionError);
    expect(m.removeAttendeeTag).not.toHaveBeenCalled();
    expect(m.removeMemberHonorEntry).not.toHaveBeenCalled();
  });
});

describe("who may set the links", () => {
  it("refuses an Area Coordinator, which changes nothing", async () => {
    await expect(updateRecognition("event-1", "tag-1", coordinator, { orderItemId: "item-1" })).rejects.toBeInstanceOf(RecognitionError);
    await expect(updateRecognition("event-1", "tag-1", coordinator, { honorId: "honor-1" })).rejects.toBeInstanceOf(RecognitionError);
    expect(m.tagUpdate).not.toHaveBeenCalled();
  });

  it("lets staff map an item and an honor, audited with the ids", async () => {
    m.tagUpdate.mockResolvedValue({ ...m.tag, orderItemId: "item-1", honorId: "honor-2" });
    const result = await updateRecognition("event-1", "tag-1", staff, { orderItemId: "item-1", honorId: "honor-2" });
    expect(result).toMatchObject({ orderItemId: "item-1", honorId: "honor-2" });
    expect(m.tagUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { orderItemId: "item-1", honorId: "honor-2" } }));
  });

  it("refuses an item that is not an active AdventSource event item, and an unknown honor", async () => {
    m.itemFindFirst.mockResolvedValue(null);
    await expect(updateRecognition("event-1", "tag-1", staff, { orderItemId: "item-x" })).rejects.toMatchObject({ code: "LINK_NOT_ALLOWED" });
    m.honorFindFirst.mockResolvedValue(null);
    await expect(updateRecognition("event-1", "tag-1", staff, { honorId: "honor-x" })).rejects.toMatchObject({ code: "LINK_NOT_ALLOWED" });
    expect(m.tagUpdate).not.toHaveBeenCalled();
  });

  it("unlinks with null", async () => {
    m.tag.orderItemId = "item-1";
    m.tagUpdate.mockResolvedValue({ ...m.tag, orderItemId: null });
    await updateRecognition("event-1", "tag-1", staff, { orderItemId: null });
    expect(m.tagUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { orderItemId: null } }));
    m.tag.orderItemId = null;
  });

  it("has no coordinator route that changes a recognition", async () => {
    const { existsSync } = await import("node:fs");
    expect(existsSync("app/api/attendee/area-clubs/events/[eventId]/recognitions/[recognitionId]")).toBe(false);
  });
});

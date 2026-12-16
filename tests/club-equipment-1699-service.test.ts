import { beforeEach, describe, expect, it, vi } from "vitest";

/** Club equipment (#1699) against a mocked database: the switch, every write's checks and audit, and the lending rules. Synthetic data only. */

const mocks = vi.hoisted(() => {
  const prisma = {
    $transaction: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
    clubEquipmentItem: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
    clubEquipmentLoan: { findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn(), aggregate: vi.fn(), count: vi.fn() },
    clubRosterMember: { findMany: vi.fn(), findFirst: vi.fn() },
  };
  return { prisma, writeAuditLog: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { setClubFeature } from "@/modules/club-features/repository";
import {
  ClubEquipmentError,
  clubEquipmentAvailable,
  clubEquipmentStatus,
  createClubEquipmentItem,
  deleteClubEquipmentItem,
  lendClubEquipment,
  loadClubEquipment,
  returnClubEquipment,
  updateClubEquipmentItem,
} from "@/modules/club-equipment/repository";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

const now = new Date("2026-11-12T12:00:00.000Z");
const actor = { accountId: "account-1" };
const director = clubCapabilities("DIRECTOR");
const p = mocks.prisma;

beforeEach(() => {
  vi.clearAllMocks();
  p.$transaction.mockImplementation(async (work: (tx: typeof p) => unknown) => work(p));
  p.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  p.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  p.clubOptionalFeature.createMany.mockResolvedValue({ count: 1 });
  p.clubOptionalFeature.deleteMany.mockResolvedValue({ count: 1 });
  p.clubEquipmentItem.count.mockResolvedValue(0);
  p.clubEquipmentItem.create.mockResolvedValue({ id: "item-1" });
  p.clubEquipmentItem.updateMany.mockResolvedValue({ count: 1 });
  p.clubEquipmentItem.findFirst.mockResolvedValue({ id: "item-1", quantity: 4, condition: "GOOD", name: "Six-person tent", location: "Shelf", notes: "Poles in bag" });
  p.clubEquipmentItem.deleteMany.mockResolvedValue({ count: 1 });
  p.clubEquipmentLoan.aggregate.mockResolvedValue({ _sum: { quantity: 1 } });
  p.clubEquipmentLoan.create.mockResolvedValue({ id: "loan-1" });
  p.clubEquipmentLoan.updateMany.mockResolvedValue({ count: 1 });
  p.clubEquipmentLoan.findFirst.mockResolvedValue({ id: "loan-1", itemId: "item-1", quantity: 2, dueDate: "2026-11-05" });
  p.clubRosterMember.findFirst.mockResolvedValue({ id: "m1", person: { firstName: "Ann", lastName: "Example" } });
});

describe("switching equipment on and off", () => {
  it("is audited when switched on, with the club, the feature and the director's account", async () => {
    await setClubFeature("club-1", "club-equipment", true, actor);
    expect(p.clubOptionalFeature.createMany).toHaveBeenCalledWith({ data: [{ organizationId: "club-1", featureKey: "club-equipment", enabledByAccountId: "account-1" }], skipDuplicates: true });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CLUB_FEATURE_ENABLED", entityId: "club-1", metadata: expect.objectContaining({ featureKey: "club-equipment", actorAttendeeAccountId: "account-1" }) }),
      expect.anything(),
    );
  });

  it("is audited when switched off, and keeps the club's list", async () => {
    await setClubFeature("club-1", "club-equipment", false, actor);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_FEATURE_DISABLED" }), expect.anything());
    expect(p.clubEquipmentItem.deleteMany).not.toHaveBeenCalled();
  });

  it("offers equipment only to someone who may manage it and only while on, and reads nothing otherwise", async () => {
    expect(await clubEquipmentAvailable("club-1", director)).toBe(true);
    expect(await clubEquipmentAvailable("club-1", clubCapabilities("REGISTRAR"))).toBe(false);
    p.clubOptionalFeature.findUnique.mockResolvedValue(null);
    expect(await clubEquipmentAvailable("club-1", director)).toBe(false);
    expect(await loadClubEquipment("club-1", director, now)).toBeNull();
    expect(p.clubEquipmentItem.findMany).not.toHaveBeenCalled();
  });

  it("refuses every write while the feature is off", async () => {
    p.clubOptionalFeature.findUnique.mockResolvedValue(null);
    await expect(createClubEquipmentItem("club-1", { name: "Tent", quantity: 1, condition: "GOOD" }, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    await expect(lendClubEquipment("club-1", "item-1", { borrowerMemberId: "m1", quantity: 1, dueDate: "2026-11-20" }, actor, now)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    await expect(returnClubEquipment("club-1", "loan-1", { condition: "GOOD" }, actor, now)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(p.clubEquipmentItem.create).not.toHaveBeenCalled();
    expect(p.clubEquipmentLoan.create).not.toHaveBeenCalled();
  });
});

describe("the list, what is out and the overdue list", () => {
  it("works out the shelf count, orders overdue by due date and offers only this year's active roster", async () => {
    p.clubEquipmentItem.findMany.mockResolvedValue([
      { id: "i2", name: "Stove", quantity: 2, condition: "FAIR", location: null, notes: null, loans: [{ id: "l2", borrowerName: "Dana Sample", quantity: 1, dueDate: "2026-11-12", returnedAt: null }] },
      { id: "i1", name: "Tent", quantity: 4, condition: "GOOD", location: "Shelf", notes: null, loans: [
        { id: "l1", borrowerName: "Ann Example", quantity: 3, dueDate: "2026-11-01", returnedAt: null },
        { id: "l3", borrowerName: "Zed Sample", quantity: 1, dueDate: "2026-11-09", returnedAt: null },
      ] },
    ]);
    p.clubRosterMember.findMany.mockResolvedValue([{ id: "m2", attendeeType: "ADULT", person: { firstName: "Dana", lastName: "Sample" } }]);
    const view = (await loadClubEquipment("club-1", director, now))!;
    expect(view.items.map((item) => [item.name, item.available, item.out])).toEqual([["Stove", 1, 1], ["Tent", 0, 4]]);
    expect(view.overdue.map((entry) => [entry.loanId, entry.overdueDays])).toEqual([["l1", 11], ["l3", 3]]);
    expect(view.people).toEqual([{ id: "m2", name: expect.stringContaining("Dana"), typeLabel: expect.any(String) }]);
    expect(p.clubRosterMember.findMany.mock.calls[0]![0].where).toEqual({ organizationId: "club-1", clubYear: "2026-27", status: "ACTIVE" });
    expect(p.clubEquipmentItem.findMany.mock.calls[0]![0].where).toEqual({ organizationId: "club-1" });
  });

  it("counts items and overdue loans for the Club tools tile, for this club only", async () => {
    p.clubEquipmentItem.count.mockResolvedValue(6);
    p.clubEquipmentLoan.count.mockResolvedValue(2);
    expect(await clubEquipmentStatus("club-1", now)).toEqual({ items: 6, overdue: 2 });
    expect(p.clubEquipmentLoan.count).toHaveBeenCalledWith({ where: { organizationId: "club-1", returnedAt: null, dueDate: { lt: "2026-11-12" } } });
  });
});

describe("adding, changing and deleting an item", () => {
  it("adds an item with the creator and audits ids and counts only", async () => {
    await createClubEquipmentItem("club-1", { name: "Tent", quantity: 3, condition: "NEW", location: "Shelf A" }, actor);
    expect(p.clubEquipmentItem.create.mock.calls[0]![0].data).toMatchObject({ organizationId: "club-1", name: "Tent", quantity: 3, createdByAccountId: "account-1" });
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_EQUIPMENT_ITEM_ADDED", entityType: "ClubEquipmentItem", entityId: "item-1" });
    expect(JSON.stringify(audit)).not.toContain("Tent");
    expect(JSON.stringify(audit)).not.toContain("Shelf A");
  });

  it("attributes a staff user acting as director to the user, with the act-as", async () => {
    await createClubEquipmentItem("club-1", { name: "Tent", quantity: 1, condition: "GOOD" }, { userId: "staff-1", actAsId: "act-1" });
    expect(p.clubEquipmentItem.create.mock.calls[0]![0].data).toMatchObject({ createdByUserId: "staff-1" });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ actorUserId: "staff-1", metadata: expect.objectContaining({ actAsId: "act-1" }) });
  });

  it("stops at the limit", async () => {
    p.clubEquipmentItem.count.mockResolvedValue(500);
    await expect(createClubEquipmentItem("club-1", { name: "Tent", quantity: 1, condition: "GOOD" }, actor)).rejects.toMatchObject({ code: "LIMIT_REACHED" });
  });

  it("will not take the count below what is out, and says how many are out", async () => {
    p.clubEquipmentLoan.aggregate.mockResolvedValue({ _sum: { quantity: 3 } });
    await expect(updateClubEquipmentItem("club-1", "item-1", { quantity: 2 }, actor)).rejects.toMatchObject({ code: "QUANTITY_BELOW_OUT" });
    expect(p.clubEquipmentItem.update).not.toHaveBeenCalled();
    await updateClubEquipmentItem("club-1", "item-1", { quantity: 3, location: null }, actor);
    expect(p.clubEquipmentItem.update.mock.calls[0]![0].data).toEqual({ quantity: 3, location: null });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_EQUIPMENT_ITEM_UPDATED", metadata: expect.objectContaining({ changed: ["quantity", "location"] }) });
  });

  it("writes nothing and audits nothing when nothing changed", async () => {
    await updateClubEquipmentItem("club-1", "item-1", { quantity: 4, condition: "GOOD" }, actor);
    expect(p.clubEquipmentItem.update).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("leaves out a name, place or note that is the same as the stored one, and writes nothing if all are", async () => {
    await updateClubEquipmentItem("club-1", "item-1", { name: "Six-person tent", location: "Shelf", notes: "Poles in bag" }, actor);
    expect(p.clubEquipmentItem.update).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    await updateClubEquipmentItem("club-1", "item-1", { name: "Six-person tent", location: "Garage", notes: "Poles in bag" }, actor);
    expect(p.clubEquipmentItem.update.mock.calls[0]![0].data).toEqual({ location: "Garage" });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ metadata: expect.objectContaining({ changed: ["location"] }) });
  });

  it("answers 'not found' to another club's item or a made-up id", async () => {
    p.clubEquipmentItem.updateMany.mockResolvedValue({ count: 0 });
    await expect(updateClubEquipmentItem("club-1", "item-9", { quantity: 2 }, actor)).rejects.toMatchObject({ code: "ITEM_NOT_FOUND" });
    await expect(deleteClubEquipmentItem("club-1", "item-9", actor)).rejects.toMatchObject({ code: "ITEM_NOT_FOUND" });
    await expect(lendClubEquipment("club-1", "item-9", { borrowerMemberId: "m1", quantity: 1, dueDate: "2026-11-20" }, actor, now)).rejects.toMatchObject({ code: "ITEM_NOT_FOUND" });
    expect(p.clubEquipmentItem.updateMany.mock.calls[0]![0].where).toEqual({ id: "item-9", organizationId: "club-1" });
  });

  it("refuses to delete an item that is out, and deletes one that is not, with a count of the history", async () => {
    await expect(deleteClubEquipmentItem("club-1", "item-1", actor)).rejects.toMatchObject({ code: "ITEM_OUT" });
    expect(p.clubEquipmentItem.deleteMany).not.toHaveBeenCalled();
    p.clubEquipmentLoan.aggregate.mockResolvedValue({ _sum: { quantity: null } });
    p.clubEquipmentLoan.count.mockResolvedValue(5);
    await deleteClubEquipmentItem("club-1", "item-1", actor);
    expect(p.clubEquipmentItem.deleteMany).toHaveBeenCalledWith({ where: { id: "item-1", organizationId: "club-1" } });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_EQUIPMENT_ITEM_DELETED", metadata: expect.objectContaining({ loansDeleted: 5 }) });
  });
});

describe("lending", () => {
  const input = { borrowerMemberId: "m1", quantity: 2, dueDate: "2026-11-20" };

  it("lends to an active roster member of this club year, keeping their name, and audits ids only", async () => {
    await lendClubEquipment("club-1", "item-1", input, actor, now);
    expect(p.clubRosterMember.findFirst.mock.calls[0]![0].where).toEqual({ id: "m1", organizationId: "club-1", clubYear: "2026-27", status: "ACTIVE" });
    expect(p.clubEquipmentLoan.create.mock.calls[0]![0].data).toMatchObject({ organizationId: "club-1", itemId: "item-1", quantity: 2, borrowerMemberId: "m1", dueDate: "2026-11-20", createdByAccountId: "account-1" });
    expect(p.clubEquipmentLoan.create.mock.calls[0]![0].data.borrowerName).toContain("Ann");
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_EQUIPMENT_LENT", entityType: "ClubEquipmentLoan", entityId: "loan-1" });
    expect(JSON.stringify(audit)).not.toContain("Ann");
  });

  it("takes the item's lock first, so two lends cannot both take the last one", async () => {
    await lendClubEquipment("club-1", "item-1", input, actor, now);
    expect(p.clubEquipmentItem.updateMany.mock.invocationCallOrder[0]!).toBeLessThan(p.clubEquipmentLoan.aggregate.mock.invocationCallOrder[0]!);
  });

  it("refuses more than is on the shelf", async () => {
    p.clubEquipmentLoan.aggregate.mockResolvedValue({ _sum: { quantity: 3 } });
    await expect(lendClubEquipment("club-1", "item-1", input, actor, now)).rejects.toMatchObject({ code: "NOT_ENOUGH_AVAILABLE", message: "Only 1 is on the shelf right now." });
    p.clubEquipmentLoan.aggregate.mockResolvedValue({ _sum: { quantity: 4 } });
    await expect(lendClubEquipment("club-1", "item-1", input, actor, now)).rejects.toMatchObject({ code: "NOT_ENOUGH_AVAILABLE", message: "None are on the shelf right now." });
    expect(p.clubEquipmentLoan.create).not.toHaveBeenCalled();
  });

  it("refuses a past due date, today being fine, and a person who is not on this roster", async () => {
    await expect(lendClubEquipment("club-1", "item-1", { ...input, dueDate: "2026-11-11" }, actor, now)).rejects.toMatchObject({ code: "DUE_IN_PAST" });
    await lendClubEquipment("club-1", "item-1", { ...input, dueDate: "2026-11-12" }, actor, now);
    p.clubRosterMember.findFirst.mockResolvedValue(null);
    await expect(lendClubEquipment("club-1", "item-1", input, actor, now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(p.clubEquipmentLoan.create).toHaveBeenCalledTimes(1);
  });
});

describe("taking an item back", () => {
  it("closes the loan with the condition and who did it, lowers the item if it came back worse, and audits", async () => {
    await returnClubEquipment("club-1", "loan-1", { condition: "POOR" }, actor, now);
    expect(p.clubEquipmentLoan.updateMany).toHaveBeenCalledWith({
      where: { id: "loan-1", organizationId: "club-1", returnedAt: null },
      data: { returnedAt: now, returnedCondition: "POOR", returnedByAccountId: "account-1" },
    });
    expect(p.clubEquipmentItem.update).toHaveBeenCalledWith({ where: { id: "item-1" }, data: { condition: "POOR" } });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({
      action: "CLUB_EQUIPMENT_RETURNED", entityId: "loan-1",
      metadata: expect.objectContaining({ returnedCondition: "POOR", wasOverdue: true, itemConditionChanged: true, quantity: 2 }),
    });
  });

  it("leaves the item's condition alone when it came back as good or better", async () => {
    await returnClubEquipment("club-1", "loan-1", { condition: "NEW" }, actor, now);
    expect(p.clubEquipmentItem.update).not.toHaveBeenCalled();
  });

  it("says so when the loan was already taken back, and for another club's or a made-up loan", async () => {
    p.clubEquipmentLoan.updateMany.mockResolvedValue({ count: 0 });
    await expect(returnClubEquipment("club-1", "loan-1", { condition: "GOOD" }, actor, now)).rejects.toMatchObject({ code: "ALREADY_RETURNED" });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    p.clubEquipmentLoan.findFirst.mockResolvedValue(null);
    await expect(returnClubEquipment("club-1", "loan-9", { condition: "GOOD" }, actor, now)).rejects.toBeInstanceOf(ClubEquipmentError);
    expect(p.clubEquipmentLoan.findFirst.mock.calls[0]![0].where).toEqual({ id: "loan-1", organizationId: "club-1" });
  });
});

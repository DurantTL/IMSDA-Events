import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const tx = {
    healthSnapshotHold: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(async () => ({ scope: "PERSON", personId: "person-1", eventId: null })),
    },
  };
  return { tx, audit: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ HEALTH_RECORDS_ENABLED: false }) }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ $transaction: async (fn: (t: typeof state.tx) => unknown) => fn(state.tx) }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: state.audit }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: vi.fn() }));
vi.mock("@/modules/health-records/acknowledgment", () => ({ requireHealthPrivacyAcknowledgment: vi.fn() }));
vi.mock("@/modules/health-records/crypto", () => ({ openSnapshotField: vi.fn() }));

import { liftSnapshotHold, parseHoldApproverName } from "@/modules/health-records/snapshot-access-repository";

/** Lifting a hold records who gave legal approval (#2140). Synthetic names only. */

const admin = { kind: "SYSTEM_ADMIN" as const, userId: "admin-1" };
const REASON = "Synthetic reason for lifting the hold";
const NOW = new Date("2026-12-12T15:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  state.tx.healthSnapshotHold.updateMany.mockResolvedValue({ count: 1 });
});

describe("the legal approver's name", () => {
  it("is trimmed, tidied and bounded", () => {
    expect(parseHoldApproverName("  Sam   Example \n")).toBe("Sam Example");
    expect(() => parseHoldApproverName("")).toThrow(/legal approval/);
    expect(() => parseHoldApproverName("A")).toThrow(/legal approval/);
    expect(() => parseHoldApproverName(undefined)).toThrow(/legal approval/);
    expect(() => parseHoldApproverName("x".repeat(121))).toThrow(/120/);
  });
});

describe("liftSnapshotHold", () => {
  it("refuses a lift with no approver name and changes nothing", async () => {
    await expect(liftSnapshotHold(admin, "hold-1", REASON, "", NOW)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(liftSnapshotHold(admin, "hold-1", REASON, "   ", NOW)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(state.tx.healthSnapshotHold.updateMany).not.toHaveBeenCalled();
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("stores the approver on the hold and audits it with the reason", async () => {
    await expect(liftSnapshotHold(admin, "hold-1", REASON, " Sam Example ", NOW)).resolves.toEqual({ holdId: "hold-1" });
    expect(state.tx.healthSnapshotHold.updateMany).toHaveBeenCalledWith({
      where: { id: "hold-1", liftedAt: null },
      data: { liftedAt: NOW, liftedByUserId: "admin-1", liftReason: REASON, liftApprovedBy: "Sam Example" },
    });
    expect(state.audit).toHaveBeenCalledTimes(1);
    expect(state.audit.mock.calls[0]![0]).toMatchObject({
      action: "HEALTH_SNAPSHOT_HOLD_LIFTED",
      entityId: "hold-1",
      metadata: { reason: REASON, approvedBy: "Sam Example", scope: "PERSON" },
    });
  });
});

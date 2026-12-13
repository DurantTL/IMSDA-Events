import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const row = { current: null as Record<string, unknown> | null };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    healthRetentionSettings: {
      findUnique: vi.fn(async () => row.current),
      upsert: vi.fn(async (args: { update: Record<string, unknown> }) => { row.current = { id: "health-retention", ...args.update }; return row.current; }),
    },
  };
  return { row, tx, audit: vi.fn(), session: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ HEALTH_RECORDS_ENABLED: true }) }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ ...state.tx, $transaction: async (fn: (t: typeof state.tx) => unknown) => fn(state.tx) }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: state.audit }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: state.session }));
vi.mock("@/modules/health-records/acknowledgment", () => ({ requireHealthPrivacyAcknowledgment: vi.fn() }));
vi.mock("@/modules/health-records/crypto", () => ({ openSnapshotField: vi.fn() }));

import { loadHealthRetentionPeriods } from "@/modules/health-records/retention-settings";
import { updateRetentionSettings, viewRetentionSettings } from "@/modules/health-records/snapshot-access-repository";
import { DEFAULT_HEALTH_RETENTION_PERIODS } from "@/modules/health-records/snapshot-retention";

/** Editable retention periods: the loader, who may change them, the reason rule and the audit row (#2139). Synthetic ids only. */

const admin = { kind: "SYSTEM_ADMIN" as const, userId: "admin-1" };
const REASON = "Synthetic reason to shorten the period";
const stored = { id: "health-retention", ...DEFAULT_HEALTH_RETENTION_PERIODS };
const loaded = DEFAULT_HEALTH_RETENTION_PERIODS;

beforeEach(() => {
  vi.clearAllMocks();
  state.row.current = { ...stored };
});

describe("loadHealthRetentionPeriods", () => {
  it("reads the stored periods", async () => {
    state.row.current = { ...stored, minorKeepUntilAge: 21, graceDays: 30 };
    await expect(loadHealthRetentionPeriods(state.tx as never)).resolves.toMatchObject({ minorKeepUntilAge: 21, graceDays: 30 });
  });

  it("falls back to the constants when the row is missing or holds an out-of-bounds value", async () => {
    state.row.current = null;
    await expect(loadHealthRetentionPeriods(state.tx as never)).resolves.toEqual(DEFAULT_HEALTH_RETENTION_PERIODS);
    state.row.current = { ...stored, minorKeepUntilAge: 3 };
    await expect(loadHealthRetentionPeriods(state.tx as never)).resolves.toEqual(DEFAULT_HEALTH_RETENTION_PERIODS);
  });
});

describe("who may view or change the periods", () => {
  it("refuses a Clubs Administrator and anyone who is not a system administrator, and writes nothing", async () => {
    await expect(updateRetentionSettings({ kind: "SYSTEM_ADMIN", userId: "c-1", viaClubsAdministrator: true }, { loaded, periods: DEFAULT_HEALTH_RETENTION_PERIODS })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(viewRetentionSettings({ kind: "SYSTEM_ADMIN", userId: "c-1", viaClubsAdministrator: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateRetentionSettings({ kind: "HEALTH_ROLE" } as never, { loaded, periods: DEFAULT_HEALTH_RETENTION_PERIODS })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.tx.healthRetentionSettings.upsert).not.toHaveBeenCalled();
  });
});

describe("updateRetentionSettings", () => {
  it("refuses lowering a value without a reason, or with a short one, and changes nothing", async () => {
    const lowered = { ...DEFAULT_HEALTH_RETENTION_PERIODS, minorKeepUntilAge: 21 };
    await expect(updateRetentionSettings(admin, { loaded, periods: lowered })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(updateRetentionSettings(admin, { loaded, periods: lowered, reason: "short" })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(state.tx.healthRetentionSettings.upsert).not.toHaveBeenCalled();
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("saves a lowered value with a reason and audits old value, new value, who and the reason", async () => {
    const result = await updateRetentionSettings(admin, { loaded, periods: { ...DEFAULT_HEALTH_RETENTION_PERIODS, minorKeepUntilAge: 21 }, reason: REASON });
    expect(result).toMatchObject({ changed: true });
    expect(state.tx.healthRetentionSettings.upsert).toHaveBeenCalledTimes(1);
    expect(state.audit.mock.calls[0]![0]).toMatchObject({
      actorUserId: "admin-1",
      action: "HEALTH_RETENTION_SETTINGS_CHANGED",
      metadata: { changes: [{ field: "minorKeepUntilAge", from: 26, to: 21 }], lowered: ["minorKeepUntilAge"], reason: REASON },
    });
  });

  it("saves a raise with no reason, and audits it", async () => {
    await updateRetentionSettings(admin, { loaded, periods: { ...DEFAULT_HEALTH_RETENTION_PERIODS, graceDays: 120 } });
    expect(state.audit.mock.calls[0]![0]).toMatchObject({ actorUserId: "admin-1", metadata: { changes: [{ field: "graceDays", from: 90, to: 120 }], lowered: [], reason: null } });
  });

  it("needs a reason for a mixed save that lowers any value", async () => {
    await expect(updateRetentionSettings(admin, { loaded, periods: { ...DEFAULT_HEALTH_RETENTION_PERIODS, graceDays: 120, adultYearsAfterEvent: 4 } })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("refuses values that are not whole numbers within the bounds", async () => {
    for (const bad of [{ minorKeepUntilAge: 17 }, { minorKeepUntilAge: 41 }, { adultYearsAfterEvent: 0 }, { adultYearsAfterEvent: 51 }, { graceDays: -1 }, { graceDays: 366 }, { graceDays: 1.5 }, { graceDays: "90" }]) {
      await expect(updateRetentionSettings(admin, { loaded, periods: { ...DEFAULT_HEALTH_RETENTION_PERIODS, ...bad }, reason: REASON })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    }
    await expect(updateRetentionSettings(admin, { loaded, periods: {} })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("accepts the bounds themselves", async () => {
    await expect(updateRetentionSettings(admin, { loaded, periods: { ...DEFAULT_HEALTH_RETENTION_PERIODS, minorKeepUntilAge: 40, graceDays: 365, adultYearsAfterEvent: 50 } })).resolves.toMatchObject({ changed: true });
  });

  it("writes nothing for a save that changes nothing", async () => {
    await expect(updateRetentionSettings(admin, { loaded, periods: DEFAULT_HEALTH_RETENTION_PERIODS })).resolves.toMatchObject({ changed: false });
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("locks the row and refuses when the stored values are not the ones the form was opened with", async () => {
    // Another administrator raised the grace period after this form loaded.
    state.row.current = { ...stored, graceDays: 120 };
    await expect(updateRetentionSettings(admin, { loaded, periods: { ...DEFAULT_HEALTH_RETENTION_PERIODS, minorKeepUntilAge: 30 } })).rejects.toMatchObject({
      code: "CONFLICT",
      message: "These values changed since you opened the page. Reload to see them.",
    });
    expect(state.tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(state.tx.healthRetentionSettings.upsert).not.toHaveBeenCalled();
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("does not let a stale form undo another administrator's raise without a reason", async () => {
    state.row.current = { ...stored, graceDays: 120 };
    // The stale form would write 90 back over 120, a lowering that would otherwise need a reason.
    await expect(updateRetentionSettings(admin, { loaded, periods: DEFAULT_HEALTH_RETENTION_PERIODS })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state.tx.healthRetentionSettings.upsert).not.toHaveBeenCalled();
  });

  it("refuses a save that sends no loaded values", async () => {
    await expect(updateRetentionSettings(admin, { periods: { ...DEFAULT_HEALTH_RETENTION_PERIODS, graceDays: 120 } } as never)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(state.tx.healthRetentionSettings.upsert).not.toHaveBeenCalled();
  });
});

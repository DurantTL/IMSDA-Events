import { describe, expect, it, vi } from "vitest";

/** Automatic deletion for the attendee event tools (#87): the date boundaries and the hold. Synthetic data only. */

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
const audit = vi.hoisted(() => vi.fn());
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: audit }));

const db = vi.hoisted(() => ({
  exhibitorLead: { findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
  networkingMeeting: { findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
  networkingProfile: { findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
  networkingReport: { findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
  healthSnapshotHold: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  attendeeAccountPersonLink: { findMany: vi.fn(async () => [{ accountId: "held-account" }]) },
  personMerge: { findMany: vi.fn(async () => []) },
  $executeRaw: vi.fn(),
  $transaction: vi.fn(async (run: (tx: unknown) => unknown): Promise<unknown> => run(db)),
}));

import { NETWORKING_RETENTION_TEXT, networkingCutoff, SAFETY_REPORT_RETENTION_TEXT, safetyReportCutoff, SHARED_CARD_RETENTION_TEXT, sharedCardCutoff } from "@/modules/attendee-event-retention/periods";
import { applyAttendeeToolRetention } from "@/modules/attendee-event-retention/sweep";

const ended = new Date("2027-06-03T22:00:00Z");
const after = (days: number, seconds = 0) => new Date(ended.getTime() + days * 86_400_000 + seconds * 1000);
/** The same comparison the queries make. */
const due = (cutoff: Date, value = ended) => value <= cutoff;

describe("keep times", () => {
  it("deletes cards from 90 days and networking records from 30 days after the end, not a second before", () => {
    expect(due(sharedCardCutoff(after(90, -1)))).toBe(false);
    expect(due(sharedCardCutoff(after(90)))).toBe(true);
    expect(due(networkingCutoff(after(30, -1)))).toBe(false);
    expect(due(networkingCutoff(after(30)))).toBe(true);
  });

  it("keeps a report a calendar year", () => {
    expect(due(safetyReportCutoff(new Date("2028-06-03T21:59:59Z")))).toBe(false);
    expect(due(safetyReportCutoff(new Date("2028-06-03T22:00:00Z")))).toBe(true);
  });

  it("says the periods in plain words", () => {
    expect(SHARED_CARD_RETENTION_TEXT).toContain("90 days after the event ends");
    expect(NETWORKING_RETENTION_TEXT).toContain("30 days after the event ends");
    expect(SAFETY_REPORT_RETENTION_TEXT).toContain("1 year");
  });
});

describe("the sweep", () => {
  const now = new Date("2029-01-01T00:00:00Z");

  it("asks for a report to be old by both its event and its own date, and leaves held ones", async () => {
    db.healthSnapshotHold.findMany.mockResolvedValue([{ scope: "PERSON", personId: "held-person", eventId: null }, { scope: "EVENT", personId: null, eventId: "held-event" }]);
    await applyAttendeeToolRetention(now);
    const where = db.networkingReport.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }];
    const cutoff = safetyReportCutoff(now);
    expect(where[0].where).toEqual({
      createdAt: { lte: cutoff }, event: { endsAt: { lte: cutoff } }, eventId: { notIn: ["held-event"] },
      reportedPersonId: { notIn: ["held-person"] }, reportedAccountId: { notIn: ["held-account"] }, reporterAccountId: { notIn: ["held-account"] },
    });
    expect(audit).not.toHaveBeenCalled();
  });

  it("locks the accounts before deleting, and audits counts only", async () => {
    db.networkingProfile.findMany.mockResolvedValueOnce([{ id: "p1", attendeeAccountId: "acct-1" }]);
    db.networkingProfile.deleteMany.mockResolvedValueOnce({ count: 1 });
    await expect(applyAttendeeToolRetention(now)).resolves.toEqual({ sharedCards: 0, meetings: 0, profiles: 1, reports: 0 });
    const lock = db.$executeRaw.mock.calls.findIndex((call) => call[1] === "networking:acct-1");
    expect(db.$executeRaw.mock.invocationCallOrder[lock]!).toBeLessThan(db.networkingProfile.deleteMany.mock.invocationCallOrder[0]!);
    expect(audit.mock.calls[0]![0].metadata).toEqual({ kind: "profiles", count: 1 });
  });
});

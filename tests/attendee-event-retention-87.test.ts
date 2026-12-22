import { beforeEach, describe, expect, it, vi } from "vitest";

/** Automatic deletion for the attendee event tools (#87): the date boundaries and the hold. Synthetic data only. */

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
const audit = vi.hoisted(() => vi.fn());
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: audit }));

const db = vi.hoisted(() => ({
  exhibitorLead: { findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
  networkingMeeting: { findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
  networkingProfile: { findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
  networkingReport: { findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn(async () => ({ count: 0 })) },
  healthSnapshotHold: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  event: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  auditLog: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  person: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  attendeeAccount: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  personMerge: { findMany: vi.fn(async () => []) },
  $executeRaw: vi.fn(),
  $transaction: vi.fn(async (run: (tx: unknown) => unknown): Promise<unknown> => run(db)),
}));

import { NETWORKING_RETENTION_TEXT, networkingCutoff, SAFETY_REPORT_RETENTION_TEXT, safetyReportCutoff, SHARED_CARD_RETENTION_TEXT, sharedCardCutoff } from "@/modules/attendee-event-retention/periods";
import { effectiveEventEnd } from "@/modules/attendee-event-retention/event-end";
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
    expect(SAFETY_REPORT_RETENTION_TEXT).toContain("or after the report if that is later");
  });
});

describe("when an event is over", () => {
  const timezone = "America/Chicago";

  it("keeps a chosen end time", () => {
    expect(effectiveEventEnd({ endsAt: ended, timezone })).toEqual(ended);
    expect(effectiveEventEnd({ endsAt: ended, timezone, locations: [{ lastDay: "2027-06-03" }, { lastDay: null }] })).toEqual(ended);
  });

  it("runs an event with no chosen time, and a later location, to the end of the local day", () => {
    const noon = new Date("2027-06-03T12:00:00Z");
    expect(effectiveEventEnd({ endsAt: noon, timezone })).toEqual(new Date("2027-06-04T05:00:00Z"));
    expect(effectiveEventEnd({ endsAt: noon, timezone, locations: [{ lastDay: "2027-06-10" }] })).toEqual(new Date("2027-06-11T05:00:00Z"));
  });
});

describe("the sweep", () => {
  const now = new Date("2029-01-01T00:00:00Z");
  const past = (id: string, lastDay: string | null = null) => ({ id, endsAt: ended, timezone: "America/Chicago", locations: [{ lastDay }] });

  beforeEach(() => {
    vi.clearAllMocks();
    db.event.findMany.mockResolvedValue([past("event-1"), past("held-event")]);
  });

  const reportWhere = () => (db.networkingReport.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;

  it("asks for a report to be old by both its event and its own date, and leaves held ones", async () => {
    db.healthSnapshotHold.findMany.mockResolvedValueOnce([{ scope: "PERSON", personId: "held-person", eventId: null }, { scope: "EVENT", personId: null, eventId: "held-event" }]);
    // An account that is theirs by email and name, with no link.
    db.person.findMany.mockResolvedValueOnce([{ firstName: "Sample", lastName: "Reporter", normalizedEmail: "sample@example.test" }]);
    db.attendeeAccount.findMany.mockResolvedValueOnce([{ id: "unlinked-account", email: "sample@example.test", firstName: "Sample", lastName: "Reporter", displayName: "", personLink: null }]);
    await applyAttendeeToolRetention(now);
    const cutoff = safetyReportCutoff(now);
    expect(reportWhere()).toEqual({
      createdAt: { lte: cutoff }, eventId: { in: ["event-1"] },
      reportedPersonId: { notIn: ["held-person"] }, reportedAccountId: { notIn: ["unlinked-account"] }, reporterAccountId: { notIn: ["unlinked-account"] },
    });
    expect(audit).not.toHaveBeenCalled();
  });

  it("asks for the record itself to be old, not only its event", async () => {
    await applyAttendeeToolRetention(now);
    const where = (mock: ReturnType<typeof vi.fn>) => (mock.mock.calls[0] as unknown as [{ where: unknown }])[0].where;
    expect(where(db.exhibitorLead.findMany)).toEqual({ eventId: { in: ["event-1", "held-event"] }, consentedAt: { lte: sharedCardCutoff(now) } });
    expect(where(db.networkingMeeting.findMany)).toEqual({ eventId: { in: ["event-1", "held-event"] }, createdAt: { lte: networkingCutoff(now) } });
    expect(where(db.networkingProfile.findMany)).toEqual({
      eventId: { in: ["event-1", "held-event"] }, createdAt: { lte: networkingCutoff(now) },
      OR: [{ removedAt: null }, { removedAt: { lte: networkingCutoff(now) } }],
    });
  });

  it("leaves an event whose location runs later, or whose dates were just changed", async () => {
    db.event.findMany.mockResolvedValue([past("later-location", "2028-12-30"), past("redated"), past("synced"), past("renamed")]);
    const before = { endsAt: ended.toISOString(), timezone: "America/Chicago" };
    db.auditLog.findMany.mockResolvedValue([
      { eventId: "redated", action: "EVENT_SETTINGS_UPDATED", metadata: { before, after: { endsOn: "2027-06-01" } } },
      { eventId: "synced", action: "CALENDAR_EVENT_DATES_UPDATED", metadata: {} },
      { eventId: "renamed", action: "EVENT_SETTINGS_UPDATED", metadata: { before, after: { endsOn: "2027-06-03" } } },
    ]);
    await applyAttendeeToolRetention(now);
    expect((db.exhibitorLead.findMany.mock.calls[0] as unknown as [{ where: { eventId: unknown } }])[0].where.eventId).toEqual({ in: ["renamed"] });
    expect(db.auditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ createdAt: { gt: new Date("2028-12-25T00:00:00Z") } }) }));
    db.auditLog.findMany.mockResolvedValue([]);
  });

  it("deletes a report only while it is still due, after locking", async () => {
    db.networkingReport.findMany.mockResolvedValueOnce([{ id: "r1", reportedAccountId: "acct-1" }]);
    db.networkingReport.deleteMany.mockResolvedValueOnce({ count: 1 });
    await applyAttendeeToolRetention(now);
    expect(db.networkingReport.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["r1"] }, ...reportWhere() } });
  });

  it("carries on with the other kinds when one fails, then fails the run", async () => {
    db.exhibitorLead.findMany.mockRejectedValueOnce(new Error("synthetic"));
    await expect(applyAttendeeToolRetention(now)).rejects.toThrow("failed for: sharedCards");
    expect(db.networkingMeeting.findMany).toHaveBeenCalled();
    expect(db.networkingProfile.findMany).toHaveBeenCalled();
    expect(db.networkingReport.findMany).toHaveBeenCalled();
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

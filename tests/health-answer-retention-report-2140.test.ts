import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const noDelete = (name: string) => vi.fn(async () => { throw new Error(`${name} must never be called by the dry run`); });
  const prisma = {
    auditLog: { findFirst: vi.fn(async (...args: unknown[]): Promise<{ id: string } | null> => { void args; return null; }), deleteMany: noDelete("auditLog.deleteMany") },
    healthRetentionSettings: { findUnique: vi.fn(async (): Promise<Record<string, number> | null> => null) },
    healthSnapshotHold: { findMany: vi.fn(async () => [] as Array<{ scope: string; personId: string | null; eventId: string | null }>) },
    event: { findMany: vi.fn(async () => [] as unknown[]) },
    registrationFormVersion: { findMany: vi.fn(async () => [] as unknown[]) },
    registration: { findMany: vi.fn(async () => [] as unknown[]), update: noDelete("registration.update"), updateMany: noDelete("registration.updateMany") },
    registrationAttendee: { update: noDelete("registrationAttendee.update"), updateMany: noDelete("registrationAttendee.updateMany"), deleteMany: noDelete("registrationAttendee.deleteMany") },
    publicRegistrationSubmission: { update: noDelete("publicRegistrationSubmission.update"), deleteMany: noDelete("publicRegistrationSubmission.deleteMany") },
    clubRosterMember: { findMany: vi.fn(async () => [] as unknown[]) },
    clubFormSubmission: { findMany: vi.fn(async () => [] as unknown[]), update: noDelete("clubFormSubmission.update"), updateMany: noDelete("clubFormSubmission.updateMany"), deleteMany: noDelete("clubFormSubmission.deleteMany") },
  };
  return { prisma, audit: vi.fn(async (...args: unknown[]) => { void args; return {}; }), logError: vi.fn(), logWarn: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => state.prisma }));
vi.mock("@/lib/logger", () => ({ logError: state.logError, logWarn: state.logWarn }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: state.audit }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrLocked: (sealed: string) => ({ locked: false, birthDate: sealed.replace("sealed:", "") }) }));
vi.mock("@/modules/health-records/flag", () => ({ healthRecordsEnabled: () => true }));
vi.mock("@/modules/health-records/snapshot-repository", () => ({ sealStartedEventSnapshots: vi.fn(), deleteExpiredHealthSnapshots: vi.fn(), sealHealthSnapshot: vi.fn() }));

import { runHealthAnswerRetentionReport } from "@/modules/health-records/answer-retention-report";
import { runHealthAnswerRetentionDryRun } from "@/modules/health-records/snapshot-hooks";

/**
 * The dry-run report over registrations and club forms (#2140). Synthetic ids and dates; the clock is pinned. The mocked
 * database has no way to delete or clear: any such call throws and fails the test. Answer values below are sentinel
 * strings that must never reach an audit row or a log line.
 */

const NOW = new Date("2033-01-15T18:00:00.000Z");
const SENTINEL = "SYNTHETIC-ANSWER-SENTINEL";

const field = (key: string, label: string) => ({ id: key, key, label, type: "TEXT", required: false, scope: "ATTENDEE" });
const definition = { title: "Synthetic form", confirmationMessage: "Thanks", sections: [{ id: "sec1", title: "About you", fields: [field("allergies", "Allergies"), field("nickname", "Nickname"), field("birth_date", "Birth date")] }] };
/** An older version that no longer passes today's schema (no title, short section id): still read, not skipped. */
const oldDefinition = { sections: [{ id: "s1", fields: [{ key: "allergies", label: "Allergies", type: "TEXT" }, { key: "nickname", label: "Nickname", type: "TEXT" }] }] };

function register(overrides: { events?: unknown[]; registrations?: unknown[]; versions?: unknown[]; holds?: Array<{ scope: string; personId: string | null; eventId: string | null }>; roster?: unknown[]; clubForms?: unknown[] } = {}) {
  const event = { id: "event-1", startsAt: new Date("2026-03-13T15:00:00.000Z"), endsAt: new Date("2026-03-15T17:00:00.000Z"), timezone: "America/Chicago" };
  state.prisma.event.findMany.mockResolvedValue(overrides.events ?? [event]);
  state.prisma.registrationFormVersion.findMany.mockResolvedValue(overrides.versions ?? [{ definition }]);
  state.prisma.registration.findMany.mockResolvedValueOnce(overrides.registrations ?? []).mockResolvedValue([]);
  state.prisma.healthSnapshotHold.findMany.mockResolvedValue(overrides.holds ?? []);
  state.prisma.clubRosterMember.findMany.mockResolvedValue(overrides.roster ?? []);
  state.prisma.clubFormSubmission.findMany.mockResolvedValueOnce(overrides.clubForms ?? []).mockResolvedValue([]);
}

const registration = (id: string, personId: string, responses: Record<string, unknown>) => ({
  id,
  attendees: [{ personId, formResponses: responses }],
  publicFormSubmission: null,
});

const lastMetadata = () => ((state.audit.mock.calls.at(-1) as unknown[])[0] as { metadata: Record<string, unknown> }).metadata;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  delete process.env.HEALTH_ANSWER_RETENTION_LIVE;
  state.prisma.auditLog.findFirst.mockResolvedValue(null);
  state.prisma.healthRetentionSettings.findUnique.mockResolvedValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.HEALTH_ANSWER_RETENTION_LIVE;
});

describe("what the report counts", () => {
  it("computes minor, adult and unknown-age records with the default periods, counts only", async () => {
    register({
      registrations: [
        // Adult (born 1980): 5 years after Mar 15, 2026 plus 90 days is long past on 2033-01-15.
        registration("reg-adult", "p-adult", { allergies: SENTINEL, birth_date: "1980-01-01" }),
        // Minor (born 2015): kept to the 26th birthday, 2041.
        registration("reg-minor", "p-minor", { allergies: SENTINEL, birth_date: "2015-06-01" }),
        // No birth date anywhere: unknown age, the longer reading (to 2052 at the latest plausible).
        registration("reg-unknown", "p-unknown", { allergies: SENTINEL }),
        // Only a non-health answer: not counted.
        registration("reg-none", "p-none", { nickname: SENTINEL }),
      ],
    });
    const result = await runHealthAnswerRetentionReport(NOW);
    expect(result).toMatchObject({ ran: true, dryRun: true, total: { checked: 3, dueNow: 1, skippedHeld: 0, unknownAge: 1 } });
    expect(lastMetadata()).toMatchObject({
      dryRun: true,
      registrations: { checked: 3, dueNow: 1, skippedHeld: 0, unknownAge: 1 },
      clubForms: { checked: 0, dueNow: 0, skippedHeld: 0, unknownAge: 0 },
      byEvent: [{ eventId: "event-1", checked: 3, dueNow: 1, skippedHeld: 0, unknownAge: 1 }],
      periods: { minorKeepUntilAge: 26, adultYearsAfterEvent: 5, graceDays: 90 },
    });
  });

  it("still reads an older form version that fails today's schema", async () => {
    register({ versions: [{ definition: oldDefinition }], registrations: [registration("reg-1", "p-1", { allergies: SENTINEL, birth_date: "1980-01-01" }), registration("reg-2", "p-2", { nickname: SENTINEL })] });
    await runHealthAnswerRetentionReport(NOW);
    expect(lastMetadata().registrations).toMatchObject({ checked: 1, dueNow: 1 });
  });

  it("counts health-type answers kept only on the public submission", async () => {
    register({
      registrations: [{ id: "reg-s", attendees: [{ personId: "p-1", formResponses: {} }], publicFormSubmission: { responses: { allergies: SENTINEL }, attendeeResponses: [] } }],
    });
    await runHealthAnswerRetentionReport(NOW);
    expect(lastMetadata().registrations).toMatchObject({ checked: 1, unknownAge: 1 });
  });

  it("uses the roster's age facts when the form has no birth date, and the settings row's periods", async () => {
    state.prisma.healthRetentionSettings.findUnique.mockResolvedValue({ minorKeepUntilAge: 26, adultYearsAfterEvent: 10, graceDays: 90, campStaffYearsAfterLeaving: 7, incidentMinorKeepUntilAge: 31, settledClaimYearsAfterSettlement: 7 });
    register({
      registrations: [registration("reg-1", "p-1", { allergies: SENTINEL })],
      roster: [{ personId: "p-1", clubYear: "2025-26", sealedBirthDate: "sealed:1985-05-05", reportedAge: null, attendeeType: "ADULT" }],
    });
    const result = await runHealthAnswerRetentionReport(NOW);
    // An adult kept 10 years is not due in 2033.
    expect(result).toMatchObject({ ran: true, total: { checked: 1, dueNow: 0, unknownAge: 0 } });
    expect(lastMetadata().periods).toMatchObject({ adultYearsAfterEvent: 10 });
  });

  it("counts club forms with sensitive answers, using the day they were filled in", async () => {
    register({
      clubForms: [
        { id: "f1", submittedAt: new Date("2026-04-01T15:00:00.000Z"), createdAt: new Date("2026-03-30T15:00:00.000Z"), rosterMember: { personId: "p-a", sealedBirthDate: "sealed:1975-01-01", reportedAge: null, attendeeType: "ADULT" } },
        { id: "f2", submittedAt: null, createdAt: new Date("2032-12-01T15:00:00.000Z"), rosterMember: null },
      ],
    });
    await runHealthAnswerRetentionReport(NOW);
    expect(lastMetadata()).toMatchObject({
      clubForms: { checked: 2, dueNow: 1, skippedHeld: 0, unknownAge: 1 },
      byEvent: [{ eventId: "club-forms", checked: 2 }],
    });
  });
});

describe("legal holds", () => {
  it("honours a hold on the person: the record is skipped, not due", async () => {
    register({
      registrations: [registration("reg-a", "p-held", { allergies: SENTINEL, birth_date: "1980-01-01" }), registration("reg-b", "p-free", { allergies: SENTINEL, birth_date: "1980-01-01" })],
      holds: [{ scope: "PERSON", personId: "p-held", eventId: null }],
    });
    await runHealthAnswerRetentionReport(NOW);
    expect(lastMetadata().registrations).toEqual({ checked: 2, dueNow: 1, skippedHeld: 1, unknownAge: 0 });
  });

  it("honours a hold on the event: every record at that event is skipped", async () => {
    register({
      registrations: [registration("reg-a", "p-1", { allergies: SENTINEL, birth_date: "1980-01-01" }), registration("reg-b", "p-2", { allergies: SENTINEL, birth_date: "1980-01-01" })],
      holds: [{ scope: "EVENT", personId: null, eventId: "event-1" }],
    });
    await runHealthAnswerRetentionReport(NOW);
    expect(lastMetadata().registrations).toEqual({ checked: 2, dueNow: 0, skippedHeld: 2, unknownAge: 0 });
  });

  it("honours a hold on the person for a club form", async () => {
    register({
      clubForms: [{ id: "f1", submittedAt: new Date("2026-04-01T15:00:00.000Z"), createdAt: new Date("2026-04-01T15:00:00.000Z"), rosterMember: { personId: "p-held", sealedBirthDate: "sealed:1975-01-01", reportedAge: null, attendeeType: "ADULT" } }],
      holds: [{ scope: "PERSON", personId: "p-held", eventId: null }],
    });
    await runHealthAnswerRetentionReport(NOW);
    expect(lastMetadata().clubForms).toEqual({ checked: 1, dueNow: 0, skippedHeld: 1, unknownAge: 0 });
  });
});

describe("what it never does", () => {
  it("writes one audit row of counts and ids, with no answer, name or birth date in it, and clears nothing", async () => {
    register({ registrations: [registration("reg-1", "p-1", { allergies: SENTINEL, birth_date: "1980-01-01", nickname: SENTINEL })] });
    await runHealthAnswerRetentionReport(NOW);
    expect(state.audit).toHaveBeenCalledTimes(1);
    const row = JSON.stringify(state.audit.mock.calls[0]![0]);
    expect(row).not.toContain(SENTINEL);
    expect(row).not.toContain("1980");
    expect(row).not.toContain("p-1");
    expect(state.audit.mock.calls[0]![0]).toMatchObject({ action: "HEALTH_ANSWER_RETENTION_REPORT", entityType: "HealthAnswerRetention" });
    expect(state.logError).not.toHaveBeenCalled();
    // The mocked tables throw on any delete or update, so reaching here means none was attempted.
  });

  it("runs at most once in 20 hours", async () => {
    register();
    state.prisma.auditLog.findFirst.mockResolvedValue({ id: "audit-1" });
    await expect(runHealthAnswerRetentionReport(NOW)).resolves.toEqual({ ran: false, reason: "RECENT_RUN" });
    expect(state.audit).not.toHaveBeenCalled();
    const where = (state.prisma.auditLog.findFirst.mock.calls[0] as unknown as [{ where: { createdAt: { gt: Date } } }])[0].where;
    expect(where.createdAt.gt.toISOString()).toBe("2033-01-14T22:00:00.000Z");
    await expect(runHealthAnswerRetentionReport(NOW, { force: true })).resolves.toMatchObject({ ran: true });
  });

  it("refuses to start in live mode: nothing is read, written or cleared", async () => {
    process.env.HEALTH_ANSWER_RETENTION_LIVE = "on";
    register({ registrations: [registration("reg-1", "p-1", { allergies: SENTINEL })] });
    await expect(runHealthAnswerRetentionReport(NOW)).resolves.toEqual({ ran: false, reason: "LIVE_MODE_REFUSED" });
    await expect(runHealthAnswerRetentionDryRun(NOW)).resolves.toEqual({ ran: false, reason: "LIVE_MODE_REFUSED" });
    expect(state.logWarn).toHaveBeenCalledTimes(1);
    expect(state.logError).not.toHaveBeenCalled();
    expect(state.prisma.event.findMany).not.toHaveBeenCalled();
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("never throws from the sweep hook, and logs no value", async () => {
    state.prisma.event.findMany.mockRejectedValueOnce(new Error("synthetic database failure"));
    state.prisma.healthSnapshotHold.findMany.mockResolvedValue([]);
    await expect(runHealthAnswerRetentionDryRun(NOW)).resolves.toBeNull();
    expect(state.logError).toHaveBeenCalledTimes(1);
  });
});

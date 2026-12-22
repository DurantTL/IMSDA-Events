import { beforeEach, describe, expect, it, vi } from "vitest";

/** The morning summary of submitted Monthly Records, against an in-memory stand-in. Clubs and addresses are synthetic. */
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  setting: null as null | { recipients: string[]; lastSummaryDate?: string | null },
  notices: [] as Row[],
  reports: new Map<string, Row>(),
  outbox: [] as Row[],
  audit: [] as Row[],
  emailConfigured: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/lib/logger", () => ({ logError: () => undefined }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({}) }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => state.emailConfigured,
  getAccountEmailSender: () => ({ name: "Sender", address: "sender@example.test", replyTo: "reply@example.test" }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: async ({ messageIds }: { messageIds: string[] }) => ({ sentIds: messageIds }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Row) => { state.audit.push(entry); } }));
vi.mock("@/lib/prisma", () => {
  const client = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(client),
    monthlyReportNoticeSetting: {
      findUnique: async () => state.setting,
      upsert: async ({ create }: { create: { recipients: string[] } }) => { state.setting = { recipients: create.recipients }; },
      updateMany: async ({ data }: { data: { lastSummaryDate: string } }) => {
        if (state.setting!.lastSummaryDate === data.lastSummaryDate) return { count: 0 };
        state.setting!.lastSummaryDate = data.lastSummaryDate;
        return { count: 1 };
      },
    },
    monthlyReportNotice: {
      create: async ({ data }: { data: Row }) => { state.notices.push({ id: `n${state.notices.length + 1}`, sentAt: null, ...data }); },
      findMany: async () => state.notices
        .filter((row) => !row.sentAt && state.reports.get(row.reportId as string)?.status === "SUBMITTED")
        .map((row) => ({ ...row, report: state.reports.get(row.reportId as string) })),
      updateMany: async ({ where, data }: { where: { id?: { in: string[] }; reportId?: string }; data: Row }) => {
        const rows = state.notices.filter((row) => !row.sentAt && (where.id ? where.id.in.includes(row.id as string) : row.reportId === where.reportId));
        rows.forEach((row) => Object.assign(row, data));
        return { count: rows.length };
      },
      deleteMany: async () => { state.notices = state.notices.filter((row) => row.sentAt); },
    },
    messageOutbox: { create: async ({ data }: { data: Row }) => { state.outbox.push(data); return { id: `m${state.outbox.length}` }; } },
  };
  return { getPrisma: () => client };
});

import { noteRecordSubmitted, sendDueSubmissionSummary, setSubmissionNoticeRecipients } from "@/modules/club-reports/submission-notices";
import { getPrisma } from "@/lib/prisma";

const tx = () => getPrisma() as unknown as Parameters<typeof noteRecordSubmitted>[0];
const report = (id: string, club: string, firstSubmittedAt: string, status = "SUBMITTED") =>
  state.reports.set(id, { organizationId: `org-${id}`, reportMonth: "2026-11", status, firstSubmittedAt: new Date(firstSubmittedAt), organization: { name: club } });
const submit = (reportId: string, at: string, resubmitted = false) => noteRecordSubmitted(tx(), { reportId, resubmitted, now: new Date(at) });
// 6:30 AM Central on December 11.
const morning = new Date("2026-12-11T12:30:00Z");

beforeEach(() => {
  state.setting = { recipients: ["office@example.test", "second@example.test"] };
  state.notices = [];
  state.reports.clear();
  state.outbox = [];
  state.audit = [];
  state.emailConfigured = true;
});

describe("Monthly Record submission summary", () => {
  it("keeps and sends nothing while no address is set", async () => {
    state.setting = null;
    report("a", "Ridge Club", "2026-12-09T18:00:00Z");
    await submit("a", "2026-12-09T18:00:00Z");
    expect(state.notices).toHaveLength(0);
    expect((await sendDueSubmissionSummary({ now: morning })).status).toBe("NO_RECIPIENTS");
    expect(state.outbox).toHaveLength(0);
  });

  it("sends each address one email listing club, month, timing, new or resubmitted and a link, once", async () => {
    report("a", "Ridge Club", "2026-12-09T18:00:00Z");
    report("b", "Valley Club", "2026-12-11T03:00:00Z");
    await submit("a", "2026-12-09T18:00:00Z");
    await submit("a", "2026-12-10T18:00:00Z", true);
    await submit("b", "2026-12-11T03:00:00Z");

    expect(await sendDueSubmissionSummary({ now: morning })).toMatchObject({ status: "RAN", records: 2, queued: 2, delivered: 2 });
    expect(state.outbox.map((row) => row.recipientEmail)).toEqual(["office@example.test", "second@example.test"]);
    const body = String(state.outbox[0]!.bodyTextSnapshot);
    expect(body).toContain("Ridge Club: November 2026, on time, new");
    expect(body).toContain("Valley Club: November 2026, on time, new");
    expect(body).toContain("https://events.example.test/admin/clubs/reports/org-a/2026-11");

    expect((await sendDueSubmissionSummary({ now: morning })).queued).toBe(0);
    expect(state.outbox).toHaveLength(2);
  });

  it("says late and resubmitted, and leaves what came in after 6 AM for the next day", async () => {
    report("a", "Ridge Club", "2026-12-11T01:00:00Z");
    report("b", "Valley Club", "2026-12-11T13:00:00Z");
    state.reports.get("a")!.firstSubmittedAt = new Date("2026-12-12T01:00:00Z");
    await submit("a", "2026-12-11T01:00:00Z", true);
    await submit("b", "2026-12-11T12:10:00Z");

    expect((await sendDueSubmissionSummary({ now: morning })).records).toBe(1);
    expect(String(state.outbox[0]!.bodyTextSnapshot)).toContain("Ridge Club: November 2026, late, resubmitted");
    expect((await sendDueSubmissionSummary({ now: new Date("2026-12-12T12:30:00Z") })).records).toBe(1);
  });

  it("waits before 6 AM, without email set up, and for a reopened record", async () => {
    report("a", "Ridge Club", "2026-12-09T18:00:00Z", "DRAFT");
    await submit("a", "2026-12-09T18:00:00Z");
    expect((await sendDueSubmissionSummary({ now: new Date("2026-12-11T11:00:00Z") })).status).toBe("NOT_DUE");
    state.emailConfigured = false;
    expect((await sendDueSubmissionSummary({ now: morning })).status).toBe("EMAIL_NOT_CONFIGURED");
    state.emailConfigured = true;
    expect((await sendDueSubmissionSummary({ now: morning })).queued).toBe(0);
    expect(state.notices[0]!.sentAt).toBeNull();
  });

  it("sends one summary a day, judging a reopened record by its latest submit", async () => {
    report("a", "Ridge Club", "2026-12-09T18:00:00Z", "DRAFT");
    report("b", "Valley Club", "2026-12-10T18:00:00Z");
    await submit("a", "2026-12-09T18:00:00Z");
    await submit("b", "2026-12-10T18:00:00Z");
    expect((await sendDueSubmissionSummary({ now: morning })).records).toBe(1);

    // Submitted again that afternoon: nothing more today, one "new" line tomorrow.
    state.reports.get("a")!.status = "SUBMITTED";
    await submit("a", "2026-12-11T20:00:00Z", true);
    expect((await sendDueSubmissionSummary({ now: new Date("2026-12-11T20:15:00Z") })).queued).toBe(0);
    expect((await sendDueSubmissionSummary({ now: new Date("2026-12-12T12:30:00Z") })).records).toBe(1);
    expect(String(state.outbox.at(-1)!.bodyTextSnapshot)).toContain("Ridge Club: November 2026, on time, new");
    expect(state.notices.filter((row) => row.reportId === "a")).toHaveLength(1);
  });

  it("rejects a bad address and drops waiting notices when turned off, auditing counts only", async () => {
    await expect(setSubmissionNoticeRecipients("not-an-address", "user-1")).rejects.toThrow("Address 1");
    report("a", "Ridge Club", "2026-12-09T18:00:00Z");
    await submit("a", "2026-12-09T18:00:00Z");
    expect(await setSubmissionNoticeRecipients("", "user-1")).toEqual({ recipients: [] });
    expect(state.notices).toHaveLength(0);
    expect(JSON.stringify(state.audit)).not.toContain("example.test");
  });
});

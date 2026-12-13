import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The two Area Coordinator review emails (#1701) against an in-memory outbox: the director's returned-items email
 * (batched, waiting, only with the switch on), the coordinator's resubmission email, escaping, and that a failure to
 * queue or deliver never reaches the caller. Synthetic people and clubs only.
 */
type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  settings: [] as Row[],
  reports: [] as Row[],
  reviews: [] as Row[],
  orgs: [] as Row[],
  directorGrants: [] as Row[],
  accounts: [] as Row[],
  coordinatorGrants: [] as Row[],
  outbox: [] as Row[],
  audit: [] as Row[],
  logged: [] as string[],
  delivered: [] as string[][],
  configured: true,
  failOutboxCreate: false,
  failDelivery: false,
  nextId: 1,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/lib/logger", () => ({ logError: (message: string) => { db.logged.push(message); } }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Row) => { db.audit.push(entry); } }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Events" }) }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => db.configured,
  getAccountEmailSender: () => ({ name: "Events", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({
  processAccountEmailQueue: async ({ messageIds }: { messageIds: string[] }) => {
    if (db.failDelivery) throw new Error("provider down");
    db.delivered.push(messageIds);
    return { sentIds: messageIds };
  },
}));
vi.mock("@/modules/organizations/area-coordinators", () => ({
  coordinatorMinistriesForAccount: async (accountId: string) => {
    const grant = db.coordinatorGrants.find((row) => row.attendeeAccountId === accountId && row.revokedAt == null);
    return grant ? (grant.ministries as string[]) : [];
  },
}));

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const outboxMatches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => {
  if (key === "metadata") return sameJson((row.metadata as Row | undefined)?.[(value as { path: string[] }).path[0]!], (value as { equals: unknown }).equals);
  return row[key] === value;
});
const reviewMatches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => (value === null ? row[key] == null : row[key] === value));

const client = {
  $transaction: async (work: (tx: unknown) => unknown) => {
    const before = { outbox: db.outbox.map((row) => ({ ...row })), audit: [...db.audit] };
    try {
      return await work(client);
    } catch (error) {
      db.outbox = before.outbox;
      db.audit = before.audit;
      throw error;
    }
  },
  $queryRaw: async () => [],
  monthlyRecordAreaReviewSetting: {
    findUnique: async ({ where }: { where: { clubYear: string } }) => db.settings.find((row) => row.clubYear === where.clubYear) ?? null,
    findFirst: async () => null,
  },
  clubMonthlyReport: {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const report = db.reports.find((row) => row.id === where.id);
      return report ? { ...report, organization: { name: db.orgs.find((org) => org.id === report.organizationId)!.name } } : null;
    },
  },
  clubMonthlyReportItemReview: {
    findMany: async ({ where }: { where: Row }) => db.reviews.filter((row) => reviewMatches(row, where)),
  },
  clubDirectorGrant: {
    findMany: async ({ where }: { where: { organizationId: string; role: { in: string[] } } }) =>
      db.directorGrants.filter((grant) => grant.organizationId === where.organizationId && where.role.in.includes(grant.role as string))
        .filter((grant) => {
          const account = db.accounts.find((row) => row.id === grant.attendeeAccountId)!;
          return !account.disabledAt && account.status === "ACTIVE";
        })
        .map((grant) => ({ ...grant, attendeeAccount: db.accounts.find((row) => row.id === grant.attendeeAccountId) })),
  },
  attendeeAccount: {
    findFirst: async ({ where }: { where: { id: string } }) => {
      const account = db.accounts.find((row) => row.id === where.id);
      return account && !account.disabledAt && account.status === "ACTIVE" ? account : null;
    },
  },
  organization: {
    findUnique: async ({ where }: { where: { id: string } }) => db.orgs.find((row) => row.id === where.id) ?? null,
    findFirst: async ({ where }: { where: { id: string; clubKind: { in: string[] } } }) =>
      db.orgs.find((row) => row.id === where.id && where.clubKind.in.includes(row.clubKind as string)) ?? null,
  },
  messageOutbox: {
    findFirst: async ({ where }: { where: Row }) => db.outbox.find((row) => outboxMatches(row, where)) ?? null,
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const hit = db.outbox.filter((row) => outboxMatches(row, where));
      hit.forEach((row) => Object.assign(row, data));
      return { count: hit.length };
    },
    create: async ({ data }: { data: Row }) => {
      if (db.failOutboxCreate) throw new Error("database down");
      if (db.outbox.some((row) => row.idempotencyKey === data.idempotencyKey)) throw Object.assign(new Error("unique"), { code: "P2002" });
      const row = { id: `msg-${db.nextId++}`, ...data };
      db.outbox.push(row);
      return row;
    },
  },
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));

import { cancelPendingReturnNotices, noteItemDecision, notifyResubmitted, takeReturnedBeforeResubmit } from "@/modules/club-reports/area-review-notices";
import { RETURN_NOTICE_DELAY_MS, resubmittedEmail, returnedItemsEmail } from "@/modules/club-reports/area-review-notices-domain";
import { plainTextToEmailBodyHtml } from "@/modules/communications/email-layout";

const now = new Date("2026-11-12T15:00:00.000Z");
const later = new Date(now.getTime() + 60_000);

function seed() {
  Object.assign(db, {
    settings: [{ clubYear: "2026-27", enabled: true }],
    reports: [{ id: "report-1", organizationId: "club-1", reportMonth: "2026-10", clubYear: "2026-27" }],
    reviews: [],
    orgs: [{ id: "club-1", name: "Aspen Pathfinders", clubKind: "PATHFINDER" }, { id: "club-2", name: "Birch Adventurers", clubKind: "ADVENTURER" }],
    directorGrants: [
      { organizationId: "club-1", role: "DIRECTOR", attendeeAccountId: "acct-dir", effectiveFrom: new Date("2026-01-01T00:00:00Z"), effectiveTo: null, revokedAt: null },
      { organizationId: "club-1", role: "DEPUTY", attendeeAccountId: "acct-dep", effectiveFrom: new Date("2026-01-01T00:00:00Z"), effectiveTo: null, revokedAt: null },
      { organizationId: "club-1", role: "DIRECTOR", attendeeAccountId: "acct-old", effectiveFrom: new Date("2020-01-01T00:00:00Z"), effectiveTo: new Date("2021-01-01T00:00:00Z"), revokedAt: null },
      { organizationId: "club-2", role: "DIRECTOR", attendeeAccountId: "acct-other", effectiveFrom: new Date("2026-01-01T00:00:00Z"), effectiveTo: null, revokedAt: null },
    ],
    accounts: [
      { id: "acct-dir", displayName: "Dana Director", email: "Dana@Example.test", status: "ACTIVE", disabledAt: null },
      { id: "acct-dep", displayName: "Dee Deputy", email: "dee@example.test", status: "ACTIVE", disabledAt: null },
      { id: "acct-old", displayName: "Old Director", email: "old@example.test", status: "ACTIVE", disabledAt: null },
      { id: "acct-other", displayName: "Other Club", email: "other@example.test", status: "ACTIVE", disabledAt: null },
      { id: "acct-ac", displayName: "Alex Coordinator", email: "alex@example.test", status: "ACTIVE", disabledAt: null },
      { id: "acct-ac2", displayName: "Blake Coordinator", email: "blake@example.test", status: "ACTIVE", disabledAt: null },
    ],
    coordinatorGrants: [
      { attendeeAccountId: "acct-ac", revokedAt: null, ministries: ["PATHFINDER"] },
      { attendeeAccountId: "acct-ac2", revokedAt: null, ministries: ["PATHFINDER"] },
    ],
    outbox: [], audit: [], logged: [], delivered: [], configured: true, failOutboxCreate: false, failDelivery: false, nextId: 1,
  });
}
const decide = (itemKey: string, outcome: "OK" | "RETURNED", note = "", by = "acct-ac") =>
  db.reviews.push({ id: `review-${db.nextId++}`, reportId: "report-1", itemKey, outcome, note, reviewedByAccountId: by, supersededAt: null });
const messages = (key: string) => db.outbox.filter((row) => row.templateKey === key);

beforeEach(seed);

describe("the director's returned-items email", () => {
  it("queues one email each to the director and deputy, with the club, month, item and note and a sign-in link", async () => {
    decide("ratio", "RETURNED", "Please recount the ratio.");
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    const sent = messages("AREA_REVIEW_ITEMS_RETURNED");
    expect(sent.map((row) => row.recipientEmail).sort()).toEqual(["dana@example.test", "dee@example.test"]);
    const first = sent[0]!;
    expect(first.subjectSnapshot).toContain("Aspen Pathfinders");
    expect(first.subjectSnapshot).toContain("October 2026");
    expect(first.bodyTextSnapshot).toContain("Please recount the ratio.");
    expect(first.bodyTextSnapshot).toContain("https://events.example.test/account/clubs/club-1/records");
    expect(first).toMatchObject({ eventId: null, recipientKind: "ACCOUNT", status: "PENDING", metadata: { accountEmail: true, reportId: "report-1" } });
    expect((first.availableAt as Date).getTime()).toBe(now.getTime() + RETURN_NOTICE_DELAY_MS);
    // Not another club's director, not a director whose grant ended.
    expect(sent.some((row) => /other|old/.test(row.recipientEmail as string))).toBe(false);
    expect(db.audit).toHaveLength(1);
    expect(db.audit[0]).toMatchObject({ action: "AREA_REVIEW_RETURN_NOTICE_QUEUED", metadata: { recipients: 2, returnedItems: 1 } });
    expect(JSON.stringify(db.audit)).not.toContain("recount");
  });

  it("batches several items returned one after another into the one waiting email", async () => {
    decide("ratio", "RETURNED", "Recount the ratio.");
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    decide("devotions", "RETURNED", "Devotions were not logged.");
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now: later });
    decide("staffMeeting", "RETURNED", "No staff meeting date.");
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now: later });
    const sent = messages("AREA_REVIEW_ITEMS_RETURNED");
    expect(sent).toHaveLength(2);
    for (const row of sent) {
      expect(row.subjectSnapshot).toContain("3 items returned");
      for (const note of ["Recount the ratio.", "Devotions were not logged.", "No staff meeting date."]) expect(row.bodyTextSnapshot).toContain(note);
    }
    expect(db.audit).toHaveLength(1);
  });

  it("drops an item changed back to OK from the waiting email, and cancels it when nothing is left returned", async () => {
    decide("ratio", "RETURNED", "Recount.");
    decide("devotions", "RETURNED", "Log them.");
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    db.reviews.find((row) => row.itemKey === "devotions")!.outcome = "OK";
    await noteItemDecision({ reportId: "report-1", outcome: "OK", now: later });
    expect(messages("AREA_REVIEW_ITEMS_RETURNED")[0]!.bodyTextSnapshot).not.toContain("Log them.");
    db.reviews.find((row) => row.itemKey === "ratio")!.outcome = "OK";
    await noteItemDecision({ reportId: "report-1", outcome: "OK", now: later });
    expect(messages("AREA_REVIEW_ITEMS_RETURNED").every((row) => row.status === "CANCELLED")).toBe(true);
  });

  it("sends nothing for an OK, and a second email once the first has gone out", async () => {
    decide("ratio", "OK");
    await noteItemDecision({ reportId: "report-1", outcome: "OK", now });
    expect(db.outbox).toHaveLength(0);
    decide("devotions", "RETURNED", "Log them.");
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    messages("AREA_REVIEW_ITEMS_RETURNED").forEach((row) => { row.status = "SENT"; });
    decide("honors", "RETURNED", "Add the honors.");
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now: later });
    expect(messages("AREA_REVIEW_ITEMS_RETURNED")).toHaveLength(4);
  });

  it("sends nothing with the switch off or never turned on, and nothing when email is not configured", async () => {
    decide("ratio", "RETURNED", "Recount.");
    db.settings[0]!.enabled = false;
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    db.settings.length = 0;
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    db.settings.push({ clubYear: "2026-27", enabled: true });
    db.configured = false;
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    expect(db.outbox).toHaveLength(0);
    expect(db.audit).toHaveLength(0);
  });

  it("queues nothing for a club with no active director or deputy, and for a disabled account", async () => {
    decide("ratio", "RETURNED", "Recount.");
    db.accounts.find((row) => row.id === "acct-dir")!.disabledAt = new Date("2026-06-01T00:00:00Z");
    db.accounts.find((row) => row.id === "acct-dep")!.status = "PENDING";
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    expect(db.outbox).toHaveLength(0);
  });

  it("is not blocked by a failure: a database error is logged and nothing is thrown", async () => {
    decide("ratio", "RETURNED", "Recount.");
    db.failOutboxCreate = true;
    await expect(noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now })).resolves.toBeUndefined();
    expect(db.logged).toEqual(["The returned-items email could not be queued"]);
    expect(db.outbox).toHaveLength(0);
    expect(db.audit).toHaveLength(0);
  });

  it("is cancelled by a resubmission before it goes out", async () => {
    decide("ratio", "RETURNED", "Recount.");
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    expect(await cancelPendingReturnNotices(client as never, "report-1")).toBe(2);
    expect(messages("AREA_REVIEW_ITEMS_RETURNED").every((row) => row.status === "CANCELLED")).toBe(true);
  });
});

describe("escaping and what the email holds", () => {
  const hostile = `<script>alert(1)</script> & "quotes"\n\nhttps://evil.example.test/steal`;
  const club = `Aspen <b>Pathfinders</b>`;

  it("keeps a note on one line and renders every user span as escaped text", () => {
    const email = returnedItemsEmail({ directorName: "Dana <i>D</i>", clubName: club, reportMonth: "2026-10", items: [{ itemKey: "ratio", note: hostile }], recordsUrl: "https://events.example.test/account/clubs/club-1/records" });
    expect(email.bodyText).toContain("- Kept a 10:1 Pathfinder-to-staff ratio:");
    expect(email.bodyText).not.toMatch(/\n\nhttps:\/\/evil/);
    const html = plainTextToEmailBodyHtml(email.bodyText, { buttonOrigins: ["https://events.example.test"] });
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<i>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toMatch(/href="https:\/\/evil/);
  });

  it("holds no member, health or contact detail: club, month, item names, the note and a link only", () => {
    const email = returnedItemsEmail({ directorName: "Dana", clubName: "Aspen Pathfinders", reportMonth: "2026-10", items: [{ itemKey: "ratio", note: "Recount." }], recordsUrl: "https://events.example.test/account/clubs/club-1/records" });
    const resubmit = resubmittedEmail({ coordinatorName: "Alex", clubName: "Aspen Pathfinders", reportMonth: "2026-10", itemKeys: ["ratio"], reviewUrl: "https://events.example.test/account/area/club-1/reports/2026-10" });
    for (const text of [email.bodyText, resubmit.bodyText]) expect(text).not.toMatch(/@|medical|allerg|birth|phone/i);
    expect(resubmit.bodyText).not.toContain("Recount.");
  });
});

describe("the coordinator's resubmission email", () => {
  it("reads the coordinators who returned items, before the decisions are superseded, and cancels a waiting director email", async () => {
    decide("ratio", "RETURNED", "Recount.", "acct-ac");
    decide("devotions", "RETURNED", "Log them.", "acct-ac2");
    decide("honors", "OK");
    await noteItemDecision({ reportId: "report-1", outcome: "RETURNED", now });
    const returned = await takeReturnedBeforeResubmit(client as never, { id: "report-1", organizationId: "club-1", reportMonth: "2026-10", clubYear: "2026-27" });
    expect(returned).toMatchObject({ reportId: "report-1", itemKeys: expect.arrayContaining(["ratio", "devotions"]), coordinatorAccountIds: ["acct-ac", "acct-ac2"] });
    expect(messages("AREA_REVIEW_ITEMS_RETURNED").every((row) => row.status === "CANCELLED")).toBe(true);
  });

  it("returns nothing with the switch off or nothing returned", async () => {
    decide("ratio", "OK");
    expect(await takeReturnedBeforeResubmit(client as never, { id: "report-1", organizationId: "club-1", reportMonth: "2026-10", clubYear: "2026-27" })).toBeNull();
    decide("devotions", "RETURNED", "Log them.");
    db.settings[0]!.enabled = false;
    expect(await takeReturnedBeforeResubmit(client as never, { id: "report-1", organizationId: "club-1", reportMonth: "2026-10", clubYear: "2026-27" })).toBeNull();
  });

  const returned = { reportId: "report-1", reportMonth: "2026-10", organizationId: "club-1", itemKeys: ["ratio" as const, "devotions" as const], coordinatorAccountIds: ["acct-ac", "acct-ac2"] };

  it("sends one email per coordinator, naming the items and linking to the record, and delivers at once", async () => {
    await notifyResubmitted(returned, now);
    const sent = messages("AREA_REVIEW_RESUBMITTED");
    expect(sent.map((row) => row.recipientEmail).sort()).toEqual(["alex@example.test", "blake@example.test"]);
    expect(sent[0]!.bodyTextSnapshot).toContain("https://events.example.test/account/area/club-1/reports/2026-10");
    expect(sent[0]!.bodyTextSnapshot).toContain("Aspen Pathfinders");
    expect(db.delivered).toEqual([sent.map((row) => row.id)]);
    expect(db.audit.at(-1)).toMatchObject({ action: "AREA_REVIEW_RESUBMIT_NOTICE_QUEUED", metadata: { recipients: 2, returnedItems: 2 } });
  });

  it("skips a coordinator whose grant was revoked, whose ministry no longer covers the club, or whose account is disabled", async () => {
    db.coordinatorGrants.find((row) => row.attendeeAccountId === "acct-ac")!.revokedAt = new Date("2026-11-01T00:00:00Z");
    db.coordinatorGrants.find((row) => row.attendeeAccountId === "acct-ac2")!.ministries = ["ADVENTURER"];
    await notifyResubmitted(returned, now);
    expect(db.outbox).toHaveLength(0);
    db.coordinatorGrants.find((row) => row.attendeeAccountId === "acct-ac2")!.ministries = ["PATHFINDER"];
    db.accounts.find((row) => row.id === "acct-ac2")!.disabledAt = new Date("2026-11-02T00:00:00Z");
    await notifyResubmitted(returned, now);
    expect(db.outbox).toHaveLength(0);
  });

  it("sends nothing when nothing was returned, and nothing when email is not configured", async () => {
    await notifyResubmitted(null, now);
    db.configured = false;
    await notifyResubmitted(returned, now);
    expect(db.outbox).toHaveLength(0);
  });

  it("does not throw when queueing or delivery fails, and keeps a queued message for the sweep", async () => {
    db.failOutboxCreate = true;
    await expect(notifyResubmitted(returned, now)).resolves.toBeUndefined();
    expect(db.outbox).toHaveLength(0);
    db.failOutboxCreate = false;
    db.failDelivery = true;
    await expect(notifyResubmitted(returned, now)).resolves.toBeUndefined();
    expect(messages("AREA_REVIEW_RESUBMITTED")).toHaveLength(2);
    expect(db.logged).toContain("A resubmission email was queued but not delivered immediately");
  });
});

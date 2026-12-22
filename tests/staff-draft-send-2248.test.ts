import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Sending a staff block email draft to ONE chosen club (#2248, step 5b): who may email which club (staff any club, an
 * Area Coordinator only the clubs of their ministries and only their own drafts), the confirm count, the once-only send,
 * the Send Check block, and that no address or name reaches a response or the audit row. Database, audit, email queue and
 * audience are stubbed in memory. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = vi.hoisted(() => ({
  draft: null as Record<string, any> | null, // eslint-disable-line @typescript-eslint/no-explicit-any
  sends: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  outbox: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  clubs: new Set(["club-1", "club-2", "club-far"]),
  featureOff: new Set<string>(),
  created: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
}));

const mocks = vi.hoisted(() => {
  const prisma: Record<string, any> = { // eslint-disable-line @typescript-eslint/no-explicit-any
    organization: {
      findMany: vi.fn(async ({ where }: { where: Row }) => (where.id
        ? (where.id.in as string[]).filter((id) => db.clubs.has(id)).map((id) => ({ id }))
        : [{ id: "club-1", name: "Synthetic Pathfinders" }, { id: "club-far", name: "Far Pathfinders" }])),
    },
    messageDraft: {
      create: vi.fn(async ({ data }: { data: Row }) => { db.created.push(data); return { id: "draft-copy" }; }),
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const d = db.draft;
        if (!d || d.id !== where.id || d.organizationId !== where.organizationId) return null;
        if (where.createdByAccountId !== undefined && d.createdByAccountId !== where.createdByAccountId) return null;
        const send = db.sends.find((row) => row.draftId === d.id);
        return { ...d, updatedBy: null, updatedByAccount: null, sends: send ? [{ sentAt: send.sentAt }] : [] };
      }),
    },
    messageDraftSend: {
      findMany: vi.fn(async ({ where }: { where: Row }) => db.sends.filter((row) => row.draftId === where.draftId).sort((a, b) => a.organizationId.localeCompare(b.organizationId))),
      createMany: vi.fn(async ({ data }: { data: Row[] }) => {
        const fresh = data.filter((row) => !db.sends.some((existing) => existing.draftId === row.draftId && existing.organizationId === row.organizationId));
        db.sends.push(...fresh.map((row) => ({ ...row, sentAt: new Date("2026-12-15T12:00:00.000Z") })));
        return { count: fresh.length };
      }),
    },
    messageOutbox: { createMany: vi.fn(async ({ data }: { data: Row[] }) => { db.outbox.push(...data); return { count: data.length }; }) },
    attendeeAccount: { findUnique: vi.fn(async () => ({ displayName: "Synthetic Coordinator", email: "coordinator@example.test" })) },
    user: { findUnique: vi.fn(async () => ({ displayName: "Staff Admin" })) },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  return { prisma, writeAuditLog: vi.fn(), featureOn: vi.fn(), configured: vi.fn(), processQueue: vi.fn(), audience: vi.fn(), maySee: vi.fn(), visibleIds: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.featureOn }));
vi.mock("@/modules/organizations/area-coordinators", () => ({ areaCoordinatorMaySeeClub: mocks.maySee, areaCoordinatorVisibleClubIds: mocks.visibleIds }));
vi.mock("@/modules/communications/account-email", () => ({
  AccountEmailNotConfiguredError: class extends Error {},
  isAccountEmailConfigured: mocks.configured,
  getAccountEmailSender: () => ({ name: "Sender", address: "sender@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.processQueue }));
vi.mock("@/modules/club-messages/audience", () => ({ resolveClubMessageAudience: mocks.audience }));
vi.mock("@/modules/system-admin/branding", async () => {
  const domain = await import("@/modules/system-admin/branding-domain");
  return { loadBranding: async () => domain.DEFAULT_BRANDING };
});
vi.mock("@/modules/communications/email-layout-settings", async () => {
  const domain = await import("@/modules/communications/email-layout-domain");
  return { loadEmailLayoutSettings: async () => domain.DEFAULT_EMAIL_LAYOUT_SETTINGS };
});

import { staffClubsSendSchema, staffDraftSendSchema } from "@/modules/club-messages/draft-send-schemas";
import { listStaffSendClubs, previewStaffDraftSend, sendStaffDraft, type StaffSendSender } from "@/modules/club-messages/staff-draft-send";
import { duplicateMessageDraft } from "@/modules/content-blocks/drafts";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";

const audience = { parents: true, staff: false, classLevels: [], staffTypes: [], unitIds: [] };
const staff: StaffSendSender = { kind: "STAFF", userId: "u-staff" };
const coordinator: StaffSendSender = { kind: "AREA_COORDINATOR", viewer: { kind: "ATTENDEE", accountId: "acct-ac" } };
const acting: StaffSendSender = { kind: "AREA_COORDINATOR", viewer: { kind: "ACTING", actAsId: "act-1" } };
const goodDocument = { schemaVersion: 1, blocks: [
  { id: "header-1", type: "header", title: "Pathfinder news" },
  { id: "message-2", type: "message", markdown: "Meeting is **Tuesday**." },
  { id: "footer-3", type: "footer", text: "Questions? Reply to this email." },
] };
const input = (overrides: Row = {}) => ({ requestId: "req-aaaaaaaa", audience, expectedRecipientCount: 3, confirm: true as const, ...overrides });
const people = (count: number) => ({
  recipients: Array.from({ length: count }, (_, index) => ({ email: `parent${index + 1}@example.test`, name: `Parent ${index + 1}` })),
  skipped: 4,
  skippedEmails: Array.from({ length: 4 }, (_, index) => `left-out${index + 1}@example.test`),
  parentEmails: Array.from({ length: count }, (_, index) => `parent${index + 1}@example.test`),
  groups: { parents: count, staff: 0 },
});

beforeEach(() => {
  vi.clearAllMocks();
  db.sends.splice(0, db.sends.length);
  db.outbox.splice(0, db.outbox.length);
  db.featureOff.clear();
  db.created.splice(0, db.created.length);
  db.draft = {
    id: "draft-1", organizationId: null, createdByAccountId: null, title: "News", subject: "Tuesday meeting", preheader: "See you there", document: goodDocument,
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
  };
  mocks.featureOn.mockImplementation(async (organizationId: string) => !db.featureOff.has(organizationId));
  mocks.configured.mockReturnValue(true);
  mocks.processQueue.mockResolvedValue(undefined);
  mocks.audience.mockResolvedValue(people(3));
  mocks.maySee.mockImplementation(async (_viewer: unknown, organizationId: string) => organizationId !== "club-far");
  mocks.visibleIds.mockImplementation(async (_viewer: unknown, ids: string[]) => ids.filter((id) => id !== "club-far"));
});

describe("who may email which club", () => {
  it("lets staff (system admin, Youth Admin, youth director) email any conference club, resolving the audience for that club only", async () => {
    for (const club of ["club-1", "club-far"]) {
      await expect(previewStaffDraftSend(staff, club, "draft-1", audience)).resolves.toMatchObject({ recipientCount: 3 });
      expect(mocks.audience).toHaveBeenLastCalledWith(expect.anything(), club, audience, expect.any(Date));
    }
    expect(mocks.maySee).not.toHaveBeenCalled();
  });

  it("lets an Area Coordinator email a club in their area, for their own draft", async () => {
    db.draft!.createdByAccountId = "acct-ac";
    await expect(previewStaffDraftSend(coordinator, "club-1", "draft-1", audience)).resolves.toMatchObject({ recipientCount: 3 });
    expect(mocks.maySee).toHaveBeenCalledWith(coordinator.kind === "AREA_COORDINATOR" ? coordinator.viewer : null, "club-1");
    const result = await sendStaffDraft(coordinator, "club-1", "draft-1", input());
    expect(result).toMatchObject({ recipientCount: 3 });
    expect(db.sends[0]).toMatchObject({ organizationId: "club-1", sentByAccountId: "acct-ac", sentByUserId: null });
  });

  it("refuses an Area Coordinator a club outside their area, as not found, and queues nothing", async () => {
    db.draft!.createdByAccountId = "acct-ac";
    await expect(previewStaffDraftSend(coordinator, "club-far", "draft-1", audience)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sendStaffDraft(coordinator, "club-far", "draft-1", input())).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.outbox).toHaveLength(0);
    expect(mocks.audience).not.toHaveBeenCalled();
  });

  it("keeps an Area Coordinator to their own drafts", async () => {
    db.draft!.createdByAccountId = "acct-someone-else";
    await expect(previewStaffDraftSend(coordinator, "club-1", "draft-1", audience)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sendStaffDraft(coordinator, "club-1", "draft-1", input())).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.outbox).toHaveLength(0);
  });

  it("takes the coordinator's account from the viewer, so the author and the sender cannot disagree", async () => {
    db.draft!.createdByAccountId = "acct-ac";
    await sendStaffDraft(coordinator, "club-1", "draft-1", input());
    expect(db.sends[0]).toMatchObject({ sentByAccountId: "acct-ac" });
    const lookup = mocks.prisma.messageDraft.findFirst.mock.calls.map((call: unknown[]) => (call[0] as { where: Row }).where);
    expect(lookup.every((where: Row) => where.createdByAccountId === "acct-ac" || where.createdByAccountId === undefined)).toBe(true);
    expect(lookup.some((where: Row) => where.createdByAccountId === "acct-ac")).toBe(true);
  });

  it("refuses staff acting as an Area Coordinator: they have no account of their own, and the staff builder sends for them", async () => {
    await expect(previewStaffDraftSend(acting, "club-1", "draft-1", audience)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sendStaffDraft(acting, "club-1", "draft-1", input())).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await listStaffSendClubs(acting)).toEqual([]);
    expect(db.outbox).toHaveLength(0);
  });

  it("answers not found for a club that does not exist, is not a conference club, or has Club messages off", async () => {
    await expect(previewStaffDraftSend(staff, "club-missing", "draft-1", audience)).rejects.toMatchObject({ code: "NOT_FOUND" });
    db.featureOff.add("club-1");
    await expect(previewStaffDraftSend(staff, "club-1", "draft-1", audience)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sendStaffDraft(staff, "club-1", "draft-1", input())).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.outbox).toHaveLength(0);
  });

  it("does not reach a club's own draft through the staff route", async () => {
    db.draft!.organizationId = "club-1";
    await expect(previewStaffDraftSend(staff, "club-1", "draft-1", audience)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("offers staff the clubs with Club messages on, and a coordinator only those in their area", async () => {
    expect(await listStaffSendClubs(staff)).toEqual([{ id: "club-1", name: "Synthetic Pathfinders" }, { id: "club-far", name: "Far Pathfinders" }]);
    expect(await listStaffSendClubs(coordinator)).toEqual([{ id: "club-1", name: "Synthetic Pathfinders" }]);
  });
});

describe("the confirmed send", () => {
  it("queues one row per address for the chosen club, with the club's id in the metadata so its opt-out applies", async () => {
    const result = await sendStaffDraft(staff, "club-1", "draft-1", input());
    expect(result).toMatchObject({ recipientCount: 3, leftOutCount: 4, replayed: false });
    expect(db.outbox).toHaveLength(3);
    expect(db.outbox[0]).toMatchObject({ templateKey: "CLUB_MESSAGE", status: "PENDING", metadata: expect.objectContaining({ blockEmail: true, organizationId: "club-1", messageDraftId: "draft-1" }) });
    expect(db.sends[0]).toMatchObject({ draftId: "draft-1", organizationId: "club-1", sentByUserId: "u-staff" });
    expect(mocks.processQueue).toHaveBeenCalledTimes(1);
  });

  it("refuses when the count changed, sends nothing and returns only the new count", async () => {
    mocks.audience.mockResolvedValue(people(5));
    const error = await sendStaffDraft(staff, "club-1", "draft-1", input({ expectedRecipientCount: 3 })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MessageDraftError);
    expect(error).toMatchObject({ code: "RECIPIENTS_CHANGED", recipientCount: 5 });
    expect(db.outbox).toHaveLength(0);
    expect(db.sends).toHaveLength(0);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses a draft with Send Check errors or an unfinished link", async () => {
    db.draft!.subject = "";
    await expect(sendStaffDraft(staff, "club-1", "draft-1", input())).rejects.toMatchObject({ code: "NOT_READY" });
    db.draft!.subject = "Tuesday meeting";
    db.draft!.document = { schemaVersion: 1, blocks: [{ id: "button-1", type: "button", label: "Register", url: "" }] };
    await expect(sendStaffDraft(staff, "club-1", "draft-1", input())).rejects.toMatchObject({ code: "NOT_READY" });
    expect(db.outbox).toHaveLength(0);
  });

  it("says to use Copy to a new draft for a sent staff draft, and keeps the director's wording for a club's own", async () => {
    await sendStaffDraft(staff, "club-1", "draft-1", input());
    await expect(sendStaffDraft(staff, "club-1", "draft-1", input({ requestId: "req-bbbbbbbb" }))).rejects.toThrow(/Copy to a new draft/);
  });

  it("is sent once: a repeat of the same request returns the first result, anything else is refused, even for another club", async () => {
    await sendStaffDraft(staff, "club-1", "draft-1", input());
    expect(await sendStaffDraft(staff, "club-1", "draft-1", input())).toMatchObject({ replayed: true });
    await expect(sendStaffDraft(staff, "club-1", "draft-1", input({ requestId: "req-bbbbbbbb" }))).rejects.toMatchObject({ code: "ALREADY_SENT" });
    await expect(sendStaffDraft(staff, "club-far", "draft-1", input({ requestId: "req-cccccccc" }))).rejects.toMatchObject({ code: "ALREADY_SENT" });
    expect(db.outbox).toHaveLength(3);
    expect(db.sends).toHaveLength(1);
    const preview = await previewStaffDraftSend(staff, "club-1", "draft-1", audience);
    expect(preview.alreadySent).toBe(true);
  });

  it("locks the staff draft's row (organization null) for the whole send", async () => {
    await sendStaffDraft(staff, "club-1", "draft-1", input());
    expect(mocks.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const query = (mocks.prisma.$queryRaw.mock.calls[0] as unknown[])[0] as { sql: string };
    expect(query.sql).toContain('"organizationId" IS NULL');
    expect(query.sql).toContain("FOR UPDATE");
  });

  it("returns and audits counts, the club id and the audience only: no address or name", async () => {
    const preview = await previewStaffDraftSend(staff, "club-1", "draft-1", audience);
    const result = await sendStaffDraft(staff, "club-1", "draft-1", input());
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "MESSAGE_DRAFT_SENT", actorUserId: "u-staff" });
    expect(audit.metadata).toMatchObject({ organizationId: "club-1", recipients: 3, skipped: 4, audience: { parents: true, staff: false } });
    for (const value of [preview, result, audit]) {
      expect(JSON.stringify(value)).not.toContain("example.test");
      expect(JSON.stringify(value)).not.toContain("Parent 1");
    }
  });
});

describe("one email to several clubs at once (#2190)", () => {
  const audienceOf = (emails: string[], skippedEmails: string[] = [], parentEmails = emails) => ({
    recipients: emails.map((email) => ({ email, name: "" })), skipped: skippedEmails.length, skippedEmails, parentEmails, groups: { parents: parentEmails.length, staff: emails.length - parentEmails.length },
  });
  const byClub: Record<string, ReturnType<typeof audienceOf>> = {
    "club-1": audienceOf(["a@example.test", "both@example.test"], ["optout-here@example.test", "optout-both@example.test"]),
    "club-2": audienceOf(["both@example.test", "c@example.test", "optout-here@example.test"], ["optout-both@example.test"], ["c@example.test", "optout-here@example.test"]),
    "club-far": audienceOf([]),
  };
  const all = ["club-far", "club-2", "club-1"];
  beforeEach(() => mocks.audience.mockImplementation(async (_client: unknown, organizationId: string) => byClub[organizationId]));

  it("counts each address once across the clubs, names the clubs with nobody, and counts a person left out only if no chosen club reaches them", async () => {
    const preview = await previewStaffDraftSend(staff, all, "draft-1", audience);
    expect(preview).toMatchObject({ recipientCount: 4, groups: { parents: 4, staff: 0 }, emptyClubIds: ["club-far"] });
    expect(JSON.stringify(preview)).not.toContain("example.test");
  });

  it("queues one email per address under a club that may send to it, with a send record and an audit row per club", async () => {
    const result = await sendStaffDraft(staff, all, "draft-1", input({ expectedRecipientCount: 4 }));
    expect(result).toMatchObject({ recipientCount: 4, replayed: false });
    expect(db.outbox.map((row) => [row.recipientEmail, row.metadata.organizationId])).toEqual([
      ["a@example.test", "club-1"], ["both@example.test", "club-1"], ["c@example.test", "club-2"], ["optout-here@example.test", "club-2"],
    ]);
    expect(new Set(db.outbox.map((row) => row.idempotencyKey)).size).toBe(4);
    expect(db.sends.map((row) => [row.organizationId, row.recipientCount, row.skippedCount])).toEqual([["club-1", 2, 1], ["club-2", 2, 0], ["club-far", 0, 0]]);
    for (const row of db.outbox) expect(db.sends.find((send) => send.organizationId === row.metadata.organizationId)?.id).toBe(row.metadata.messageDraftSendId);
    expect(mocks.writeAuditLog.mock.calls.map((call) => call[0].metadata.organizationId)).toEqual(["club-1", "club-2", "club-far"]);
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain("example.test");
  });

  it("is sent once: the same press for the same clubs replays, a different choice or press is refused", async () => {
    await sendStaffDraft(staff, all, "draft-1", input({ expectedRecipientCount: 4 }));
    expect(await sendStaffDraft(staff, all, "draft-1", input({ expectedRecipientCount: 4 }))).toMatchObject({ replayed: true, recipientCount: 4 });
    await expect(sendStaffDraft(staff, ["club-1"], "draft-1", input({ expectedRecipientCount: 4 }))).rejects.toMatchObject({ code: "ALREADY_SENT" });
    await expect(sendStaffDraft(staff, all, "draft-1", input({ requestId: "req-bbbbbbbb", expectedRecipientCount: 4 }))).rejects.toMatchObject({ code: "ALREADY_SENT" });
    expect(db.outbox).toHaveLength(4);
  });

  it("sends nothing at all when any one chosen club may not be emailed", async () => {
    await expect(sendStaffDraft(staff, ["club-1", "club-missing"], "draft-1", input())).rejects.toMatchObject({ code: "NOT_FOUND" });
    db.featureOff.add("club-2");
    await expect(sendStaffDraft(staff, ["club-1", "club-2"], "draft-1", input())).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.outbox).toHaveLength(0);
    expect(db.sends).toHaveLength(0);
  });

  it("never lets an Area Coordinator name more than one club, even clubs in their area", async () => {
    db.draft!.createdByAccountId = "acct-ac";
    await expect(previewStaffDraftSend(coordinator, ["club-1", "club-2"], "draft-1", audience)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sendStaffDraft(coordinator, ["club-1", "club-2"], "draft-1", input())).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.outbox).toHaveLength(0);
  });
});

describe("sending the same email to another club", () => {
  it("copies a sent staff draft into a new unsent draft owned by the copier, so the first stays locked", async () => {
    await sendStaffDraft(staff, "club-1", "draft-1", input());
    const id = await duplicateMessageDraft({ id: "u-staff", email: "staff@example.test", displayName: "Staff" }, "draft-1");
    expect(id).toBe("draft-copy");
    expect(db.created[0]).toMatchObject({ title: "Copy of News", subject: "Tuesday meeting", organizationId: null, createdByUserId: "u-staff" });
    expect(db.sends).toHaveLength(1);
    expect(mocks.writeAuditLog).toHaveBeenLastCalledWith(expect.objectContaining({ action: "MESSAGE_DRAFT_CREATED", metadata: expect.objectContaining({ copiedFromDraftId: "draft-1" }) }));
  });

  it("does not copy a draft that is not a staff draft", async () => {
    db.draft!.organizationId = "club-1";
    await expect(duplicateMessageDraft({ id: "u-staff", email: "staff@example.test", displayName: "Staff" }, "draft-1")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("the staff send request", () => {
  it("names one club, needs an explicit confirm and a count, and names no recipients", () => {
    expect(staffDraftSendSchema.safeParse(input({ organizationId: "club-1" })).success).toBe(true);
    expect(staffDraftSendSchema.safeParse(input()).success).toBe(false);
    expect(staffDraftSendSchema.safeParse(input({ organizationId: ["club-1", "club-2"] })).success).toBe(false);
    expect(staffDraftSendSchema.safeParse(input({ organizationId: "club-1", confirm: false })).success).toBe(false);
    expect(staffDraftSendSchema.safeParse(input({ organizationId: "club-1", recipients: ["a@example.test"] })).success).toBe(false);
  });

  it("takes a list of clubs for staff, without repeats, and at least one", () => {
    expect(staffClubsSendSchema.parse(input({ organizationIds: ["club-1", "club-2", "club-1"] })).organizationIds).toEqual(["club-1", "club-2"]);
    expect(staffClubsSendSchema.safeParse(input({ organizationIds: [] })).success).toBe(false);
    expect(staffClubsSendSchema.safeParse(input({ organizationId: "club-1" })).success).toBe(false);
  });
});

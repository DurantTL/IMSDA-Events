import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Sending a club's block email draft to its people (#2190, step 5): the confirm step's count, the server's re-check of
 * role and count, the Send Check gate, the once-only send, the outbox rows and the audit entry. Database, audit, email
 * queue and audience are stubbed in memory. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = vi.hoisted(() => ({
  draft: null as Record<string, any> | null, // eslint-disable-line @typescript-eslint/no-explicit-any
  sends: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  outbox: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
}));

const mocks = vi.hoisted(() => {
  const prisma: Record<string, any> = { // eslint-disable-line @typescript-eslint/no-explicit-any
    messageDraft: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const d = db.draft;
        if (!d || d.id !== where.id || d.organizationId !== where.organizationId) return null;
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
    attendeeAccount: { findUnique: vi.fn(async () => ({ displayName: "Synthetic Director", email: "director@example.test" })) },
    user: { findUnique: vi.fn(async () => ({ displayName: "Staff Admin" })) },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  return {
    prisma,
    writeAuditLog: vi.fn(),
    featureOn: vi.fn(),
    configured: vi.fn(),
    processQueue: vi.fn(),
    audience: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.featureOn }));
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

import { previewClubDraftSend, sendClubDraft } from "@/modules/club-messages/draft-send";
import { clubDraftSendSchema } from "@/modules/club-messages/draft-send-schemas";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";

const audience = { parents: true, staff: false, classLevels: [], staffTypes: [], unitIds: [] };
const can = { editProfile: true };
const accountActor = { accountId: "acct-1" };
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
  db.draft = {
    id: "draft-1", organizationId: "club-1", title: "News", subject: "Tuesday meeting", preheader: "See you there", document: goodDocument,
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
  };
  mocks.featureOn.mockResolvedValue(true);
  mocks.configured.mockReturnValue(true);
  mocks.processQueue.mockResolvedValue(undefined);
  mocks.audience.mockResolvedValue(people(3));
});

describe("the confirm step's preview", () => {
  it("returns counts by group and the Send Check, and no person", async () => {
    mocks.audience.mockResolvedValue({ ...people(3), parentEmails: ["parent1@example.test", "parent2@example.test"] });
    const preview = await previewClubDraftSend("club-1", "draft-1", audience, can);
    expect(preview).toMatchObject({ recipientCount: 3, groups: { parents: 2, staff: 1 }, leftOutCount: 4, hasErrors: false, alreadySent: false });
    expect(JSON.stringify(preview)).not.toContain("example.test");
    expect(JSON.stringify(preview)).not.toContain("Parent 1");
    expect(db.outbox).toHaveLength(0);
  });

  it("hides a left-out count under three, and reports Send Check errors", async () => {
    mocks.audience.mockResolvedValue({ ...people(3), skippedEmails: ["left-out1@example.test", "left-out2@example.test"] });
    db.draft!.subject = "";
    const preview = await previewClubDraftSend("club-1", "draft-1", audience, can);
    expect(preview.leftOutCount).toBe(0);
    expect(preview.hasErrors).toBe(true);
  });

  it("refuses a role without the capability and a club with the feature off, as not found", async () => {
    await expect(previewClubDraftSend("club-1", "draft-1", audience, { editProfile: false })).rejects.toMatchObject({ code: "NOT_FOUND" });
    mocks.featureOn.mockResolvedValue(false);
    await expect(previewClubDraftSend("club-1", "draft-1", audience, can)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.audience).not.toHaveBeenCalled();
  });

  it("does not reach another club's draft", async () => {
    await expect(previewClubDraftSend("club-2", "draft-1", audience, can)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("sending", () => {
  it("queues one outbox row per address on the club message template, with the document text and the send ids", async () => {
    const result = await sendClubDraft("club-1", "draft-1", input(), can, accountActor);
    expect(result).toMatchObject({ recipientCount: 3, leftOutCount: 4, replayed: false });
    expect(db.outbox).toHaveLength(3);
    expect(db.outbox[0]).toMatchObject({
      templateKey: "CLUB_MESSAGE", recipientEmail: "parent1@example.test", subjectSnapshot: "Tuesday meeting", status: "PENDING",
      metadata: expect.objectContaining({ blockEmail: true, organizationId: "club-1", messageDraftId: "draft-1", realDelivery: true }),
    });
    expect(db.outbox[0].bodyHtmlSnapshot).toContain("Tuesday");
    expect(db.outbox[0].bodyTextSnapshot).toContain("Questions? Reply to this email.");
    expect(new Set(db.outbox.map((row) => row.idempotencyKey)).size).toBe(3);
    expect(db.sends).toHaveLength(1);
    expect(db.sends[0]).toMatchObject({ draftId: "draft-1", recipientCount: 3, sentByAccountId: "acct-1", sentByUserId: null });
    expect(mocks.processQueue).toHaveBeenCalledWith(expect.objectContaining({ messageIds: db.outbox.map((row) => row.id) }));
  });

  it("audits the send with counts only and the acting staff user", async () => {
    await sendClubDraft("club-1", "draft-1", input(), can, { userId: "u-staff", actAsId: "aa-1", viaClubsAdministrator: true });
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "MESSAGE_DRAFT_SENT", entityType: "MessageDraft", entityId: "draft-1", actorUserId: "u-staff" });
    expect(audit.metadata).toMatchObject({ organizationId: "club-1", recipients: 3, skipped: 4, actAsId: "aa-1" });
    expect(JSON.stringify(audit)).not.toContain("example.test");
  });

  it("refuses when the count changed since the person looked, sends nothing, and returns the new count", async () => {
    mocks.audience.mockResolvedValue(people(5));
    const error = await sendClubDraft("club-1", "draft-1", input({ expectedRecipientCount: 3 }), can, accountActor).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MessageDraftError);
    expect(error).toMatchObject({ code: "RECIPIENTS_CHANGED", recipientCount: 5 });
    expect(db.outbox).toHaveLength(0);
    expect(db.sends).toHaveLength(0);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    expect(mocks.processQueue).not.toHaveBeenCalled();
  });

  it("refuses when no one can get it", async () => {
    mocks.audience.mockResolvedValue(people(0));
    await expect(sendClubDraft("club-1", "draft-1", input(), can, accountActor)).rejects.toMatchObject({ code: "NO_RECIPIENTS" });
    expect(db.outbox).toHaveLength(0);
  });

  it("refuses a draft with Send Check errors, or an unfinished link", async () => {
    db.draft!.subject = "";
    await expect(sendClubDraft("club-1", "draft-1", input(), can, accountActor)).rejects.toMatchObject({ code: "NOT_READY" });
    db.draft!.subject = "Tuesday meeting";
    db.draft!.document = { schemaVersion: 1, blocks: [{ id: "button-1", type: "button", label: "Register", url: "" }] };
    await expect(sendClubDraft("club-1", "draft-1", input(), can, accountActor)).rejects.toMatchObject({ code: "NOT_READY" });
    expect(db.outbox).toHaveLength(0);
    expect(db.sends).toHaveLength(0);
  });

  it("is checked again on the server: no capability, feature off, another club, email not set up", async () => {
    await expect(sendClubDraft("club-1", "draft-1", input(), { editProfile: false }, accountActor)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(sendClubDraft("club-2", "draft-1", input(), can, accountActor)).rejects.toMatchObject({ code: "NOT_FOUND" });
    mocks.configured.mockReturnValue(false);
    await expect(sendClubDraft("club-1", "draft-1", input(), can, accountActor)).rejects.toMatchObject({ code: "EMAIL_NOT_CONFIGURED" });
    mocks.configured.mockReturnValue(true);
    mocks.featureOn.mockResolvedValue(false);
    await expect(sendClubDraft("club-1", "draft-1", input(), can, accountActor)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.outbox).toHaveLength(0);
  });

  it("cannot send twice: a repeat of the same request returns the first result, another request is refused", async () => {
    await sendClubDraft("club-1", "draft-1", input(), can, accountActor);
    const again = await sendClubDraft("club-1", "draft-1", input(), can, accountActor);
    expect(again).toMatchObject({ recipientCount: 3, replayed: true });
    await expect(sendClubDraft("club-1", "draft-1", input({ requestId: "req-bbbbbbbb" }), can, accountActor)).rejects.toMatchObject({ code: "ALREADY_SENT" });
    expect(db.outbox).toHaveLength(3);
    expect(db.sends).toHaveLength(1);
    expect(mocks.processQueue).toHaveBeenCalledTimes(1);
  });

  it("locks the draft's row for the whole send, and marks it sent in the preview", async () => {
    await sendClubDraft("club-1", "draft-1", input(), can, accountActor);
    expect(mocks.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const preview = await previewClubDraftSend("club-1", "draft-1", audience, can);
    expect(preview.alreadySent).toBe(true);
  });

  it("still succeeds when immediate delivery fails; the rows stay queued", async () => {
    mocks.processQueue.mockRejectedValue(new Error("provider down"));
    await expect(sendClubDraft("club-1", "draft-1", input(), can, accountActor)).resolves.toMatchObject({ replayed: false });
    expect(db.outbox).toHaveLength(3);
  });
});

describe("the send request", () => {
  it("needs an explicit confirm, a count and a request id, and names no recipients", () => {
    expect(clubDraftSendSchema.safeParse(input()).success).toBe(true);
    expect(clubDraftSendSchema.safeParse(input({ confirm: false })).success).toBe(false);
    expect(clubDraftSendSchema.safeParse({ ...input(), confirm: undefined }).success).toBe(false);
    expect(clubDraftSendSchema.safeParse(input({ expectedRecipientCount: 0 })).success).toBe(false);
    expect(clubDraftSendSchema.safeParse(input({ requestId: "x" })).success).toBe(false);
    expect(clubDraftSendSchema.safeParse(input({ recipients: ["a@example.test"] })).success).toBe(false);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The block builder's drafts and test send (#2190): who may use it, that a draft keeps its blocks valid, that a test goes
 * only to the signed-in person's own address, and that the preview always carries the unsubscribe link and the "why you
 * got this" line. The sign-in, role lookups, database, audit writer and email queue are stubbed. Synthetic data only.
 */

const mocks = vi.hoisted(() => {
  const prisma = {
    messageDraft: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    messageOutbox: { create: vi.fn(), count: vi.fn() },
    platformSettings: { findUnique: vi.fn() },
  };
  return {
    prisma,
    writeAuditLog: vi.fn(),
    getCurrentSession: vi.fn(),
    isActiveClubsAdministrator: vi.fn(),
    isActiveYouthAdministrator: vi.fn(),
    processQueue: vi.fn(),
    configured: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/admin-roles", () => ({
  isActiveClubsAdministrator: mocks.isActiveClubsAdministrator,
  isActiveYouthAdministrator: mocks.isActiveYouthAdministrator,
}));
vi.mock("@/modules/communications/account-email", () => ({
  AccountEmailNotConfiguredError: class extends Error {},
  isAccountEmailConfigured: mocks.configured,
  getAccountEmailSender: () => ({ name: "Sender", address: "sender@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.processQueue }));
vi.mock("@/modules/system-admin/branding", async () => {
  const domain = await import("@/modules/system-admin/branding-domain");
  return { loadBranding: async () => domain.DEFAULT_BRANDING };
});

import { POST as createRoute } from "@/app/api/admin/message-drafts/route";
import { PUT as saveRoute } from "@/app/api/admin/message-drafts/[draftId]/route";
import { POST as testSendRoute } from "@/app/api/admin/message-drafts/[draftId]/test-send/route";
import { POST as previewRoute } from "@/app/api/admin/message-drafts/preview/route";
import { requireBlockBuilderAccess } from "@/modules/content-blocks/access";
import { BUILDER_BLOCK_TYPES, newBlock, starterDocument } from "@/modules/content-blocks/block-catalog";
import { checkBlockDocument } from "@/modules/content-blocks/block-send-check";
import { draftDocumentSchema } from "@/modules/content-blocks/draft-schemas";
import { toSendableDocument } from "@/modules/content-blocks/drafts";
import { renderBlockEmailBody } from "@/modules/content-blocks/email-render";
import { blockDocumentSchema } from "@/modules/content-blocks/schema";

const origin = "https://events.imsda.test";
const request = (path: string, body?: unknown, method = "POST") => new Request(`${origin}${path}`, {
  method,
  headers: { origin, "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const ctx = (draftId: string) => ({ params: Promise.resolve({ draftId }) });

type Who = { id: string; email: string; globalRole: "SYSTEM_ADMIN" | null; clubsAdmin?: boolean; youthAdmin?: boolean };
const people = {
  systemAdmin: { id: "u-sys", email: "sys.admin@example.test", globalRole: "SYSTEM_ADMIN" } as Who,
  clubsAdmin: { id: "u-clubs", email: "clubs.admin@example.test", globalRole: null, clubsAdmin: true } as Who,
  youthAdmin: { id: "u-youth", email: "youth.admin@example.test", globalRole: null, youthAdmin: true } as Who,
  plainStaff: { id: "u-plain", email: "plain.staff@example.test", globalRole: null } as Who,
};
function as(who: Who | null) {
  mocks.getCurrentSession.mockResolvedValue(who ? { user: { id: who.id, email: who.email, displayName: "Synthetic Person", globalRole: who.globalRole }, sessionId: "s-1" } : { user: null });
  mocks.isActiveClubsAdministrator.mockImplementation(async (id: string) => id === people.clubsAdmin.id);
  mocks.isActiveYouthAdministrator.mockImplementation(async (id: string) => id === people.youthAdmin.id);
}

const updatedAt = new Date("2026-12-01T10:00:00.000Z");
const goodDocument = {
  schemaVersion: 1,
  blocks: [
    { id: "header-1", type: "header", title: "Winter Camporee" },
    { id: "message-2", type: "message", markdown: "Registration opens **next week**." },
    { id: "button-3", type: "button", label: "Register now", url: "https://example.org/register" },
  ],
};
const storedRow = (overrides: Record<string, unknown> = {}) => ({
  id: "draft-1", title: "Reminder", subject: "Winter Camporee registration opens", preheader: "Next week", document: goodDocument,
  updatedAt, updatedBy: { displayName: "Synthetic Person" }, sends: [], ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  as(people.systemAdmin);
  mocks.configured.mockReturnValue(true);
  mocks.processQueue.mockResolvedValue(undefined);
  mocks.prisma.platformSettings.findUnique.mockResolvedValue(null);
  mocks.prisma.messageDraft.findFirst.mockResolvedValue(storedRow());
  mocks.prisma.messageDraft.create.mockResolvedValue({ id: "draft-new" });
  mocks.prisma.messageDraft.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.messageDraft.deleteMany.mockResolvedValue({ count: 1 });
  mocks.prisma.messageOutbox.create.mockResolvedValue({ id: "msg-1" });
  mocks.prisma.messageOutbox.count.mockResolvedValue(0);
});

describe("who may use the builder", () => {
  it.each([["a system administrator", people.systemAdmin], ["a Clubs Administrator", people.clubsAdmin], ["a Youth Admin", people.youthAdmin]])("lets %s in", async (_label, who) => {
    as(who);
    await expect(requireBlockBuilderAccess()).resolves.toMatchObject({ id: who.id, email: who.email });
  });

  it("refuses staff with no grant (403) and a signed-out visitor (401)", async () => {
    as(people.plainStaff);
    await expect(requireBlockBuilderAccess()).rejects.toMatchObject({ status: 403 });
    as(null);
    await expect(requireBlockBuilderAccess()).rejects.toMatchObject({ status: 401 });
  });

  it("refuses every route before touching the database", async () => {
    as(people.plainStaff);
    const responses = await Promise.all([
      createRoute(request("/api/admin/message-drafts", { title: "x" })),
      saveRoute(request("/api/admin/message-drafts/draft-1", {}, "PUT"), ctx("draft-1")),
      testSendRoute(request("/api/admin/message-drafts/draft-1/test-send"), ctx("draft-1")),
      previewRoute(request("/api/admin/message-drafts/preview", {})),
    ]);
    expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403]);
    expect(mocks.prisma.messageDraft.create).not.toHaveBeenCalled();
    expect(mocks.prisma.messageOutbox.create).not.toHaveBeenCalled();
  });

  it("refuses a request from another origin", async () => {
    const foreign = new Request(`${origin}/api/admin/message-drafts/draft-1/test-send`, { method: "POST", headers: { origin: "https://elsewhere.test" } });
    expect((await testSendRoute(foreign, ctx("draft-1"))).status).toBe(403);
    expect(mocks.prisma.messageOutbox.create).not.toHaveBeenCalled();
  });
});

describe("drafts keep their blocks valid", () => {
  it("starts from a valid document and builds a valid block of every type the screen offers", () => {
    expect(draftDocumentSchema.safeParse(starterDocument()).success).toBe(true);
    const ids = new Set<string>();
    const blocks = BUILDER_BLOCK_TYPES.map((type) => {
      const block = newBlock(type, ids);
      ids.add(block.id);
      return block;
    });
    expect(ids.size).toBe(BUILDER_BLOCK_TYPES.length);
    expect(draftDocumentSchema.safeParse({ schemaVersion: 1, blocks }).success).toBe(true);
  });

  it("allows an unfinished link in a draft that the strict schema and the Send Check both stop", () => {
    const unfinished = { schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "Go", url: "javascript:alert(1)" }] };
    expect(draftDocumentSchema.safeParse(unfinished).success).toBe(true);
    expect(blockDocumentSchema.safeParse(unfinished).success).toBe(false);
    const parsed = draftDocumentSchema.parse(unfinished);
    expect(checkBlockDocument(parsed as never, { subject: "Hi", resolveImageUrl: () => null }).some((issue) => issue.level === "error")).toBe(true);
    const empty = draftDocumentSchema.parse({ schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "Go", url: "" }] });
    expect(checkBlockDocument(empty as never, { subject: "Hi", resolveImageUrl: () => null }).some((issue) => issue.level === "error" && /no link/.test(issue.message))).toBe(true);
  });

  it("treats a cleared optional link as not set, and only the strict schema's sendable copy is sendable", () => {
    const cleared = draftDocumentSchema.parse({ schemaVersion: 1, blocks: [
      { id: "e", type: "eventList", items: [{ title: "Camp", dateText: "June 1", url: "" }] },
    ] });
    const list = cleared.blocks[0];
    expect(list.type === "eventList" && list.items[0].url).toBeUndefined();
    expect(toSendableDocument(cleared).blocks).toHaveLength(1);
    const unfinished = draftDocumentSchema.parse({ schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "Go", url: "not a link" }] });
    expect(() => toSendableDocument(unfinished)).toThrow();
  });

  it("writes an event link into the plain-text part only when the link is allowed", () => {
    const doc = draftDocumentSchema.parse({ schemaVersion: 1, blocks: [{ id: "e", type: "eventList", items: [
      { title: "Good", dateText: "June 1", url: "https://example.org/a" },
      { title: "Bad", dateText: "June 2", url: "javascript:alert(1)" },
    ] }] });
    const { bodyText } = renderBlockEmailBody(doc, { subject: "Hi", resolveImageUrl: () => null } as never);
    expect(bodyText).toContain("https://example.org/a");
    expect(bodyText).not.toContain("javascript:");
  });

  it("still refuses unknown fields, raw extras, duplicate ids and too many blocks", () => {
    expect(draftDocumentSchema.safeParse({ schemaVersion: 1, blocks: [{ id: "a", type: "message", markdown: "x", html: "<b>" }] }).success).toBe(false);
    expect(draftDocumentSchema.safeParse({ schemaVersion: 1, blocks: [{ id: "a", type: "divider" }, { id: "a", type: "divider" }] }).success).toBe(false);
    expect(draftDocumentSchema.safeParse({ schemaVersion: 2, blocks: [] }).success).toBe(false);
    expect(draftDocumentSchema.safeParse({ schemaVersion: 1, blocks: Array.from({ length: 61 }, (_, index) => ({ id: `d${index}`, type: "divider" })) }).success).toBe(false);
  });

  it("saves with the version it was opened from and audits without the text", async () => {
    const body = { title: "Reminder", subject: "Hello", preheader: "", document: goodDocument, baseUpdatedAt: updatedAt.toISOString() };
    const response = await saveRoute(request("/api/admin/message-drafts/draft-1", body, "PUT"), ctx("draft-1"));
    expect(response.status).toBe(200);
    expect(mocks.prisma.messageDraft.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "draft-1", organizationId: null, createdByAccountId: null, updatedAt, sends: { none: {} } } }));
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "MESSAGE_DRAFT_UPDATED", actorUserId: people.systemAdmin.id, entityId: "draft-1" });
    expect(JSON.stringify(audit)).not.toContain("Registration opens");
  });

  it("answers 409 when someone else saved first, and 400 for an invalid document", async () => {
    mocks.prisma.messageDraft.updateMany.mockResolvedValue({ count: 0 });
    const body = { title: "Reminder", subject: "Hello", preheader: "", document: goodDocument, baseUpdatedAt: updatedAt.toISOString() };
    expect((await saveRoute(request("/api/admin/message-drafts/draft-1", body, "PUT"), ctx("draft-1"))).status).toBe(409);
    const bad = { ...body, document: { schemaVersion: 1, blocks: [{ id: "a", type: "message", markdown: "x", style: "<b>" }] } };
    expect((await saveRoute(request("/api/admin/message-drafts/draft-1", bad, "PUT"), ctx("draft-1"))).status).toBe(400);
  });

  it("audits a new draft", async () => {
    const response = await createRoute(request("/api/admin/message-drafts", { title: "Winter reminder" }));
    expect(response.status).toBe(201);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "MESSAGE_DRAFT_CREATED", actorUserId: people.systemAdmin.id }));
  });
});

describe("the preview", () => {
  it("always carries the unsubscribe link and the why-you-got-this line, as HTML and plain text", async () => {
    const response = await previewRoute(request("/api/admin/message-drafts/preview", { subject: "Hello", preheader: "", document: goodDocument }));
    expect(response.status).toBe(200);
    const body = await response.json() as { html: string; text: string; hasErrors: boolean };
    expect(body.hasErrors).toBe(false);
    expect(body.html).toContain("Unsubscribe");
    expect(body.html).toContain("You are receiving this because");
    expect(body.text).toContain("Unsubscribe or change your email preferences:");
    expect(body.text).toContain("You are receiving this because");
  });

  it("reports an email with no subject as an error", async () => {
    const response = await previewRoute(request("/api/admin/message-drafts/preview", { subject: "", preheader: "", document: goodDocument }));
    const body = await response.json() as { hasErrors: boolean; issues: { message: string }[] };
    expect(body.hasErrors).toBe(true);
    expect(body.issues.some((issue) => /needs a subject/.test(issue.message))).toBe(true);
  });
});

describe("the test send", () => {
  it("goes to the signed-in person's own address and ignores any address in the request", async () => {
    as(people.youthAdmin);
    const response = await testSendRoute(request("/api/admin/message-drafts/draft-1/test-send", { to: "someone.else@example.test", recipientEmail: "other@example.test" }), ctx("draft-1"));
    expect(response.status).toBe(202);
    expect(mocks.prisma.messageOutbox.create).toHaveBeenCalledTimes(1);
    const data = mocks.prisma.messageOutbox.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ recipientEmail: "youth.admin@example.test", recipientKind: "TEST", templateKey: "BLOCK_EMAIL_TEST", eventId: null });
    expect(data.subjectSnapshot).toBe("[Test] Winter Camporee registration opens");
    expect(JSON.stringify(data)).not.toContain("someone.else");
    expect(data.bodyHtmlSnapshot).toContain("Registration opens <strong>next week</strong>.");
    expect(data.bodyHtmlSnapshot).not.toContain("<html");
    expect(mocks.processQueue).toHaveBeenCalledWith({ messageIds: ["msg-1"], limit: 1 });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "MESSAGE_DRAFT_TEST_SENT", actorUserId: people.youthAdmin.id }));
  });

  it("is not sent while the Send Check has an error", async () => {
    mocks.prisma.messageDraft.findFirst.mockResolvedValue(storedRow({ subject: "" }));
    const response = await testSendRoute(request("/api/admin/message-drafts/draft-1/test-send"), ctx("draft-1"));
    expect(response.status).toBe(422);
    expect(mocks.prisma.messageOutbox.create).not.toHaveBeenCalled();
  });

  it("is not sent with an unfinished button link", async () => {
    const document = { schemaVersion: 1, blocks: [{ id: "button-1", type: "button", label: "Go", url: "https://" }] };
    mocks.prisma.messageDraft.findFirst.mockResolvedValue(storedRow({ document }));
    expect((await testSendRoute(request("/api/admin/message-drafts/draft-1/test-send"), ctx("draft-1"))).status).toBe(422);
    expect(mocks.prisma.messageOutbox.create).not.toHaveBeenCalled();
  });

  it("stops after ten in an hour, and when email is not set up", async () => {
    mocks.prisma.messageOutbox.count.mockResolvedValue(10);
    expect((await testSendRoute(request("/api/admin/message-drafts/draft-1/test-send"), ctx("draft-1"))).status).toBe(429);
    // The limit counts this person's test messages in the outbox, not audit rows.
    expect(mocks.prisma.messageOutbox.count).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ templateKey: "BLOCK_EMAIL_TEST", metadata: { path: ["testedByUserId"], equals: people.systemAdmin.id } }),
    }));
    mocks.prisma.messageOutbox.count.mockResolvedValue(0);
    mocks.configured.mockReturnValue(false);
    const unconfigured = await testSendRoute(request("/api/admin/message-drafts/draft-1/test-send"), ctx("draft-1"));
    expect(unconfigured.status).toBe(503);
    expect(JSON.stringify(await unconfigured.json())).toContain("Ask a system administrator");
    expect(mocks.prisma.messageOutbox.create).not.toHaveBeenCalled();
  });

  it("answers 404 for a draft that does not exist", async () => {
    mocks.prisma.messageDraft.findFirst.mockResolvedValue(null);
    expect((await testSendRoute(request("/api/admin/message-drafts/nope/test-send"), ctx("nope"))).status).toBe(404);
  });
});

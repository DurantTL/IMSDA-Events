import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An Area Coordinator's drafts (#2248): the draft module puts "created by this account" in every query for a coordinator's
 * scope, so another coordinator's draft answers not found, and the audit rows name the account and count blocks only. The
 * pages answer "not found" for anyone but a real coordinator and tell acting staff to use the staff builder. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  prisma: {
    messageDraft: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), create: vi.fn(), count: vi.fn() },
  },
  audit: vi.fn(), access: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));
vi.mock("@/modules/club-messages/area-draft-access", () => ({ resolveAreaDraftAccess: mocks.access }));
vi.mock("@/components/block-builder-drafts", () => ({ NewBlockDraftForm: () => null }));
vi.mock("@/components/block-builder", () => ({ BlockBuilder: () => null }));
vi.mock("@/components/back-link", () => ({ BackLink: () => null }));
vi.mock("@/components/coordinator-section-heading", () => ({ CoordinatorSectionHeading: () => null }));
vi.mock("@/components/navigation-link", () => ({ NavigationLink: () => null }));
vi.mock("@/modules/club-messages/staff-draft-send", () => ({ listStaffSendClubs: vi.fn(async () => []) }));

import { areaCoordinatorDraftScope, createDraft, deleteDraft, duplicateDraft, getDraft, listDrafts, saveDraft, CLUB_DRAFTS_PER_CLUB } from "@/modules/content-blocks/drafts";
import AreaMessageDraftsPage from "@/app/(public)/account/(portal)/area-clubs/messages/page";
import AreaMessageDraftPage from "@/app/(public)/account/(portal)/area-clubs/messages/[draftId]/page";

const scope = areaCoordinatorDraftScope("acct-ac");
const author = { accountId: "acct-ac" };
const document = { schemaVersion: 1 as const, blocks: [{ id: "message-1", type: "message" as const, markdown: "Hello" }] };
const row = { id: "draft-1", title: "News", subject: "Hi", preheader: "", document, updatedAt: new Date("2026-12-01T10:00:00.000Z"), updatedBy: null, updatedByAccount: { displayName: "Synthetic Coordinator" }, sends: [] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.messageDraft.findMany.mockResolvedValue([]);
  mocks.prisma.messageDraft.findFirst.mockResolvedValue(row);
  mocks.prisma.messageDraft.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.messageDraft.deleteMany.mockResolvedValue({ count: 1 });
  mocks.prisma.messageDraft.create.mockResolvedValue({ id: "draft-2" });
  mocks.prisma.messageDraft.count.mockResolvedValue(0);
});

describe("a coordinator's draft scope", () => {
  it("is staff scope narrowed to the account", () => {
    expect(scope).toEqual({ organizationId: null, createdByAccountId: "acct-ac" });
  });

  it("puts the account in every read and write", async () => {
    await listDrafts(scope);
    expect(mocks.prisma.messageDraft.findMany.mock.calls[0]![0].where).toEqual({ organizationId: null, createdByAccountId: "acct-ac" });
    await getDraft(scope, "draft-1");
    expect(mocks.prisma.messageDraft.findFirst.mock.calls[0]![0].where).toEqual({ id: "draft-1", organizationId: null, createdByAccountId: "acct-ac" });
    await saveDraft(scope, author, "draft-1", { title: "News", subject: "Hi", preheader: "", document }, "2026-12-01T10:00:00.000Z");
    expect(mocks.prisma.messageDraft.updateMany.mock.calls[0]![0].where).toMatchObject({ id: "draft-1", organizationId: null, createdByAccountId: "acct-ac", sends: { none: {} } });
    await deleteDraft(scope, author, "draft-1");
    expect(mocks.prisma.messageDraft.deleteMany.mock.calls[0]![0].where).toMatchObject({ id: "draft-1", organizationId: null, createdByAccountId: "acct-ac" });
    await duplicateDraft(scope, author, "draft-1");
    expect(mocks.prisma.messageDraft.create.mock.calls[0]![0].data).toMatchObject({ organizationId: null, createdByAccountId: "acct-ac", updatedByAccountId: "acct-ac" });
  });

  it("finds nothing for another coordinator's draft", async () => {
    mocks.prisma.messageDraft.findFirst.mockResolvedValue(null);
    mocks.prisma.messageDraft.updateMany.mockResolvedValue({ count: 0 });
    mocks.prisma.messageDraft.deleteMany.mockResolvedValue({ count: 0 });
    expect(await getDraft(scope, "draft-of-another")).toBeNull();
    await expect(saveDraft(scope, author, "draft-of-another", { title: "x", subject: "", preheader: "", document }, "2026-12-01T10:00:00.000Z")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteDraft(scope, author, "draft-of-another")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(duplicateDraft(scope, author, "draft-of-another")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps a limit on how many drafts one coordinator holds", async () => {
    mocks.prisma.messageDraft.count.mockResolvedValue(CLUB_DRAFTS_PER_CLUB);
    await expect(createDraft(scope, author, "More")).rejects.toMatchObject({ code: "LIMIT" });
    expect(mocks.prisma.messageDraft.create).not.toHaveBeenCalled();
  });

  it("holds a copy to the same limit, so Copy cannot grow past it", async () => {
    mocks.prisma.messageDraft.count.mockResolvedValue(CLUB_DRAFTS_PER_CLUB);
    await expect(duplicateDraft(scope, author, "draft-1")).rejects.toMatchObject({ code: "LIMIT" });
    expect(mocks.prisma.messageDraft.create).not.toHaveBeenCalled();
  });

  it("keeps the staff builder's scope to staff-written drafts, so a coordinator's drafts are not in it", async () => {
    const { STAFF_DRAFT_SCOPE } = await import("@/modules/content-blocks/drafts");
    await getDraft(STAFF_DRAFT_SCOPE, "draft-1");
    expect(mocks.prisma.messageDraft.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "draft-1", organizationId: null, createdByAccountId: null } }));
  });

  it("audits the account and a block count, never the text", async () => {
    await createDraft(scope, author, "News");
    await saveDraft(scope, author, "draft-1", { title: "News", subject: "Secret subject", preheader: "", document }, "2026-12-01T10:00:00.000Z");
    await deleteDraft(scope, author, "draft-1");
    expect(mocks.audit.mock.calls).toHaveLength(3);
    for (const [entry] of mocks.audit.mock.calls) {
      expect(entry.metadata).toMatchObject({ actorAttendeeAccountId: "acct-ac" });
      expect(JSON.stringify(entry)).not.toContain("Secret subject");
      expect(JSON.stringify(entry)).not.toContain("Hello");
    }
  });

  it("says to use Copy to a new draft when a sent staff draft is saved", async () => {
    mocks.prisma.messageDraft.updateMany.mockResolvedValue({ count: 0 });
    mocks.prisma.messageDraft.findFirst.mockResolvedValue({ id: "draft-1", sends: [{ id: "s1" }] });
    await expect(saveDraft(scope, author, "draft-1", { title: "x", subject: "", preheader: "", document }, "2026-12-01T10:00:00.000Z")).rejects.toThrow(/Copy to a new draft/);
  });
});

describe("the coordinator pages", () => {
  it("answer not found for a signed-out visitor or an account that is not a coordinator", async () => {
    mocks.access.mockResolvedValue(null);
    await expect(AreaMessageDraftsPage()).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(AreaMessageDraftPage({ params: Promise.resolve({ draftId: "draft-1" }) })).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.prisma.messageDraft.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.messageDraft.findFirst).not.toHaveBeenCalled();
  });

  it("show acting staff a pointer to the staff builder on the list and read nothing; the draft page is not found for them", async () => {
    mocks.access.mockResolvedValue("ACTING");
    const page = await AreaMessageDraftsPage();
    expect(JSON.stringify(page)).toContain("/admin/clubs/message-builder");
    await expect(AreaMessageDraftPage({ params: Promise.resolve({ draftId: "draft-1" }) })).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.prisma.messageDraft.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.messageDraft.findFirst).not.toHaveBeenCalled();
  });

  it("list only the coordinator's own drafts, and answer not found for a draft that is not theirs", async () => {
    mocks.access.mockResolvedValue({ viewer: { kind: "ATTENDEE", accountId: "acct-ac" }, scope, author, tester: { kind: "account", id: "acct-ac", email: "coordinator@example.test", displayName: "Synthetic Coordinator" } });
    await AreaMessageDraftsPage();
    expect(mocks.prisma.messageDraft.findMany.mock.calls[0]![0].where).toEqual({ organizationId: null, createdByAccountId: "acct-ac" });
    mocks.prisma.messageDraft.findFirst.mockResolvedValue(null);
    await expect(AreaMessageDraftPage({ params: Promise.resolve({ draftId: "draft-of-another" }) })).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.prisma.messageDraft.findFirst.mock.calls[0]![0].where).toEqual({ id: "draft-of-another", organizationId: null, createdByAccountId: "acct-ac" });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A club's block email drafts (#2190, step 4): who may keep them, that a draft belongs to one club and is never reachable
 * from another club or from the staff builder, that the club block set is enforced on the server, and that a test goes
 * only to the signed-in leader's own address. Sign-in, directory, database, audit and email queue are stubbed with an
 * in-memory draft table that honours the club filter. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = vi.hoisted(() => ({ drafts: [] as Array<Record<string, any>>, outbox: [] as Array<Record<string, any>>, seq: 0 })); // eslint-disable-line @typescript-eslint/no-explicit-any

const mocks = vi.hoisted(() => {
  const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => (value instanceof Date ? row[key]?.getTime() === value.getTime() : key === "sends" ? !row.sends?.length : row[key] === value));
  const prisma = {
    messageDraft: {
      findMany: vi.fn(async ({ where }: { where: Row }) => db.drafts.filter((row) => matches(row, where)).map((row) => ({ sends: [], ...row, updatedBy: null, updatedByAccount: row.updatedByAccountId ? { displayName: "Synthetic Director" } : null }))),
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        const row = db.drafts.find((candidate) => matches(candidate, where));
        return row ? { sends: [], ...row, updatedBy: null, updatedByAccount: row.updatedByAccountId ? { displayName: "Synthetic Director" } : null } : null;
      }),
      count: vi.fn(async ({ where }: { where: Row }) => db.drafts.filter((row) => matches(row, where)).length),
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row = { id: `new-${++db.seq}`, subject: "", preheader: "", createdByUserId: null, updatedByUserId: null, createdByAccountId: null, updatedByAccountId: null, updatedAt: new Date("2026-12-01T10:00:00.000Z"), ...data };
        db.drafts.push(row);
        return { id: row.id };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const found = db.drafts.filter((row) => matches(row, where));
        found.forEach((row) => Object.assign(row, data, { updatedAt: new Date("2026-12-02T10:00:00.000Z") }));
        return { count: found.length };
      }),
      deleteMany: vi.fn(async ({ where }: { where: Row }) => {
        const keep = db.drafts.filter((row) => !matches(row, where));
        const count = db.drafts.length - keep.length;
        db.drafts.splice(0, db.drafts.length, ...keep);
        return { count };
      }),
    },
    messageOutbox: {
      create: vi.fn(async ({ data }: { data: Row }) => { db.outbox.push(data); return { id: `msg-${db.outbox.length}` }; }),
      count: vi.fn(async () => 0),
    },
    platformSettings: { findUnique: vi.fn(async () => null) },
  };
  return {
    prisma,
    writeAuditLog: vi.fn(),
    currentStaffActingContext: vi.fn(),
    getCurrentAttendee: vi.fn(),
    getCurrentSession: vi.fn(),
    listDirectedClubs: vi.fn(),
    accountNeedsSecondStep: vi.fn(),
    featureOn: vi.fn(),
    configured: vi.fn(),
    processQueue: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/attendee-accounts/passkeys", () => ({ passkeysConfigured: vi.fn(async () => false) }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.featureOn }));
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

import { POST as createRoute } from "@/app/api/attendee/clubs/[organizationId]/message-drafts/route";
import { PUT as saveRoute, DELETE as deleteRoute } from "@/app/api/attendee/clubs/[organizationId]/message-drafts/[draftId]/route";
import { POST as testSendRoute } from "@/app/api/attendee/clubs/[organizationId]/message-drafts/[draftId]/test-send/route";
import { POST as previewRoute } from "@/app/api/attendee/clubs/[organizationId]/message-drafts/preview/route";
import { clubDraftAccessOrNull } from "@/modules/club-messages/draft-access";
import { CLUB_BLOCK_TYPES, BUILDER_BLOCK_TYPES, newBlock, starterDocument } from "@/modules/content-blocks/block-catalog";
import { clubDraftDocumentSchema, draftDocumentSchema } from "@/modules/content-blocks/draft-schemas";
import { CLUB_DRAFTS_PER_CLUB, getMessageDraft, listMessageDrafts, saveMessageDraft } from "@/modules/content-blocks/drafts";

const origin = "https://events.imsda.test";
const request = (body?: unknown, method = "POST") => new Request(`${origin}/x`, {
  method, headers: { origin, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
});
const ctx = (organizationId: string, draftId?: string) => ({ params: Promise.resolve({ organizationId, draftId: draftId ?? "none" }) });
const updatedAt = new Date("2026-12-01T10:00:00.000Z");

const goodDocument = { schemaVersion: 1, blocks: [
  { id: "header-1", type: "header", title: "Pathfinder news" },
  { id: "message-2", type: "message", markdown: "Meeting is **Tuesday**." },
] };
const savedBody = (document: unknown = goodDocument) => ({ title: "News", subject: "Tuesday meeting", preheader: "", document, baseUpdatedAt: updatedAt.toISOString() });

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
function asLeader(role: Role, organizationId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "acct-1", verifiedEmail: "director@example.test", displayName: "Synthetic Director" }, via: "attendee", sessionId: "sess-1" });
  mocks.listDirectedClubs.mockResolvedValue([{ organizationId, name: "Synthetic Club", role, sponsoringChurch: null, clubKind: "PATHFINDER" }]);
}
const draftRow = (overrides: Row = {}) => ({
  id: "draft-1", organizationId: "club-1", title: "News", subject: "Tuesday meeting", preheader: "", document: goodDocument,
  createdByAccountId: "acct-1", updatedByAccountId: "acct-1", createdByUserId: null, updatedByUserId: null, updatedAt, ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.drafts.splice(0, db.drafts.length);
  db.outbox.splice(0, db.outbox.length);
  db.seq = 0;
  asLeader("DIRECTOR");
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
  mocks.featureOn.mockResolvedValue(true);
  mocks.configured.mockReturnValue(true);
  mocks.processQueue.mockResolvedValue(undefined);
  mocks.getCurrentSession.mockResolvedValue({ user: null });
  db.drafts.push(draftRow());
});

describe("who may keep a club's drafts", () => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("lets the club's %s create, save, preview, test and delete", async (role) => {
    asLeader(role);
    expect((await createRoute(request({ title: "Spring" }), ctx("club-1"))).status).toBe(201);
    expect(db.drafts.at(-1)).toMatchObject({ organizationId: "club-1", createdByAccountId: "acct-1", createdByUserId: null });
    expect((await saveRoute(request(savedBody(), "PUT"), ctx("club-1", "draft-1"))).status).toBe(200);
    expect((await previewRoute(request({ subject: "Hi", preheader: "", document: goodDocument }), ctx("club-1"))).status).toBe(200);
    expect((await testSendRoute(request(), ctx("club-1", "draft-1"))).status).toBe(202);
    expect((await deleteRoute(request(undefined, "DELETE"), ctx("club-1", "draft-1"))).status).toBe(200);
    expect(db.drafts.find((row) => row.id === "draft-1")).toBeUndefined();
  });

  it("refuses to delete a draft that was already sent, so its send record is kept", async () => {
    db.drafts.splice(0, db.drafts.length, draftRow({ sends: [{ sentAt: new Date("2026-12-10T10:00:00.000Z") }] }));
    const response = await deleteRoute(request(undefined, "DELETE"), ctx("club-1", "draft-1"));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("ALREADY_SENT");
    expect(db.drafts.find((row) => row.id === "draft-1")).toBeDefined();
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a club %s on every route and touches nothing", async (role) => {
    asLeader(role);
    const responses = await Promise.all([
      createRoute(request({ title: "x" }), ctx("club-1")),
      saveRoute(request(savedBody(), "PUT"), ctx("club-1", "draft-1")),
      deleteRoute(request(undefined, "DELETE"), ctx("club-1", "draft-1")),
      testSendRoute(request(), ctx("club-1", "draft-1")),
      previewRoute(request({ subject: "Hi", preheader: "", document: goodDocument }), ctx("club-1")),
    ]);
    expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403, 403]);
    expect(mocks.prisma.messageDraft.create).not.toHaveBeenCalled();
    expect(mocks.prisma.messageDraft.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.messageDraft.deleteMany).not.toHaveBeenCalled();
    expect(db.outbox).toHaveLength(0);
  });

  it("answers not found to a leader of another club, a parent or Area Coordinator with no role here, and a signed-in person with no role", async () => {
    mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-2", name: "Other", role: "DIRECTOR", sponsoringChurch: null, clubKind: "PATHFINDER" }]);
    const responses = await Promise.all([
      createRoute(request({ title: "x" }), ctx("club-1")),
      saveRoute(request(savedBody(), "PUT"), ctx("club-1", "draft-1")),
      deleteRoute(request(undefined, "DELETE"), ctx("club-1", "draft-1")),
      testSendRoute(request(), ctx("club-1", "draft-1")),
      previewRoute(request({ subject: "Hi", preheader: "", document: goodDocument }), ctx("club-1")),
    ]);
    expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404, 404]);
    mocks.listDirectedClubs.mockResolvedValue([]);
    expect((await createRoute(request({ title: "x" }), ctx("club-1"))).status).toBe(404);
    expect(db.drafts).toHaveLength(1);
    expect(db.outbox).toHaveLength(0);
  });

  it("answers 401 to a signed-out visitor", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await createRoute(request({ title: "x" }), ctx("club-1"))).status).toBe(401);
    expect(await clubDraftAccessOrNull("club-1")).toBeNull();
  });

  it("answers not found when the club has not switched Club messages on", async () => {
    mocks.featureOn.mockResolvedValue(false);
    expect((await createRoute(request({ title: "x" }), ctx("club-1"))).status).toBe(404);
    expect(await clubDraftAccessOrNull("club-1")).toBeNull();
  });

  it("lets staff acting as the club's director in, attributed to the staff user, with a test to the staff address", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-1", userId: "u-staff", staffSessionId: "ss-1", actAsId: "aa-1" });
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u-staff", email: "staff.admin@example.test", displayName: "Staff Admin", globalRole: "SYSTEM_ADMIN" }, sessionId: "ss-1" });
    (mocks.prisma as Record<string, unknown>).organization = { findUnique: vi.fn(async () => ({ type: "CLUB", isActive: true, name: "Synthetic Club", clubKind: "PATHFINDER", parentOrganization: null })) };
    expect((await testSendRoute(request(), ctx("club-1", "draft-1"))).status).toBe(202);
    expect(db.outbox[0]).toMatchObject({ recipientEmail: "staff.admin@example.test", recipientKind: "TEST" });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: "u-staff" }));
    // Staff acting for another club get nothing for this one.
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-9", userId: "u-staff", staffSessionId: "ss-1", actAsId: "aa-1" });
    mocks.listDirectedClubs.mockResolvedValue([]);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await testSendRoute(request(), ctx("club-1", "draft-1"))).status).toBe(401);
  });

  it("takes the club and the author from the sign-in, not from the request", async () => {
    const response = await createRoute(request({ title: "x", organizationId: "club-2" }), ctx("club-1"));
    expect(response.status).toBe(400);
    expect(db.drafts).toHaveLength(1);
    const saved = await saveRoute(request({ ...savedBody(), organizationId: "club-2" }, "PUT"), ctx("club-1", "draft-1"));
    expect(saved.status).toBe(400);
    expect(db.drafts[0].organizationId).toBe("club-1");
  });

  it("stops at the per-club draft limit", async () => {
    for (let index = 0; index < CLUB_DRAFTS_PER_CLUB; index += 1) db.drafts.push(draftRow({ id: `many-${index}` }));
    const response = await createRoute(request({ title: "one too many" }), ctx("club-1"));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe("LIMIT");
  });
});

describe("a draft belongs to one club", () => {
  beforeEach(() => {
    db.drafts.push(draftRow({ id: "other-club", organizationId: "club-2", title: "Other club's" }));
    db.drafts.push(draftRow({ id: "staff-draft", organizationId: null, createdByAccountId: null, updatedByAccountId: null, createdByUserId: "u-1", updatedByUserId: "u-1", title: "Staff's" }));
  });

  it("answers not found for another club's draft and for a staff draft, on save, delete and test, and changes nothing", async () => {
    for (const id of ["other-club", "staff-draft"]) {
      expect((await saveRoute(request(savedBody(), "PUT"), ctx("club-1", id))).status).toBe(404);
      expect((await deleteRoute(request(undefined, "DELETE"), ctx("club-1", id))).status).toBe(404);
      expect((await testSendRoute(request(), ctx("club-1", id))).status).toBe(404);
    }
    expect(db.drafts.map((row) => row.id).sort()).toEqual(["draft-1", "other-club", "staff-draft"]);
    expect(db.drafts.find((row) => row.id === "other-club")?.title).toBe("Other club's");
    expect(db.outbox).toHaveLength(0);
  });

  it("does not use another club's id in the route to reach this club's draft", async () => {
    asLeader("DIRECTOR", "club-2");
    expect((await saveRoute(request(savedBody(), "PUT"), ctx("club-2", "draft-1"))).status).toBe(404);
    expect((await deleteRoute(request(undefined, "DELETE"), ctx("club-2", "draft-1"))).status).toBe(404);
    expect(db.drafts.find((row) => row.id === "draft-1")?.title).toBe("News");
  });

  it("keeps club drafts out of the staff builder's list, open, save and delete", async () => {
    const staff = await listMessageDrafts();
    expect(staff.map((draft) => draft.id)).toEqual(["staff-draft"]);
    expect(await getMessageDraft("draft-1")).toBeNull();
    await expect(saveMessageDraft({ id: "u-1", email: "s@example.test", displayName: "S" }, "draft-1", { title: "x", subject: "", preheader: "", document: goodDocument as never }, updatedAt.toISOString()))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.drafts.find((row) => row.id === "draft-1")?.title).toBe("News");
  });

  it("opens a club's own draft only inside the club's scope", async () => {
    const access = await clubDraftAccessOrNull("club-1");
    expect(access?.scope).toEqual({ organizationId: "club-1" });
    const { getDraft, listDrafts } = await import("@/modules/content-blocks/drafts");
    expect((await listDrafts(access!.scope)).map((draft) => draft.id)).toEqual(["draft-1"]);
    expect(await getDraft(access!.scope, "other-club")).toBeNull();
    expect(await getDraft(access!.scope, "staff-draft")).toBeNull();
    expect((await getDraft(access!.scope, "draft-1"))?.updatedByName).toBe("Synthetic Director");
  });

  it("denies the page access check to a registrar", async () => {
    asLeader("REGISTRAR");
    expect(await clubDraftAccessOrNull("club-1")).toBeNull();
  });
});

describe("the club block set is enforced on the server", () => {
  const blocked: Array<[string, Record<string, unknown>]> = [
    ["an event list", { id: "e", type: "eventList", items: [{ title: "Camp", dateText: "June 1" }] }],
    ["a banner photo", { id: "b", type: "banner", assetId: "asset1", alt: "x" }],
    ["a photo gallery", { id: "g", type: "gallery", images: [{ assetId: "a1", alt: "x" }, { assetId: "a2", alt: "y" }] }],
    ["a story with a photo", { id: "s", type: "story", heading: "H", markdown: "T", image: { assetId: "a1", alt: "x" } }],
  ];

  it.each(blocked)("refuses %s on save and on preview, and stores nothing", async (_label, block) => {
    const document = { schemaVersion: 1, blocks: [block] };
    const saved = await saveRoute(request(savedBody(document), "PUT"), ctx("club-1", "draft-1"));
    expect(saved.status).toBe(400);
    const previewed = await previewRoute(request({ subject: "Hi", preheader: "", document }), ctx("club-1"));
    expect(previewed.status).toBe(400);
    expect(db.drafts.find((row) => row.id === "draft-1")?.document).toEqual(goodDocument);
  });

  it("refuses the same blocks in the module itself, whatever the route did", async () => {
    const access = await clubDraftAccessOrNull("club-1");
    const { saveDraft } = await import("@/modules/content-blocks/drafts");
    const document = draftDocumentSchema.parse({ schemaVersion: 1, blocks: [{ id: "e", type: "eventList", items: [] }] });
    await expect(saveDraft(access!.scope, access!.author, "draft-1", { title: "x", subject: "", preheader: "", document }, updatedAt.toISOString())).rejects.toThrow();
    expect(db.drafts.find((row) => row.id === "draft-1")?.document).toEqual(goodDocument);
  });

  it("does not open a stored club draft that holds a staff-only block", async () => {
    db.drafts.push(draftRow({ id: "bad", document: { schemaVersion: 1, blocks: [{ id: "e", type: "eventList", items: [] }] } }));
    const { getDraft } = await import("@/modules/content-blocks/drafts");
    await expect(getDraft({ organizationId: "club-1" }, "bad")).rejects.toMatchObject({ code: "INVALID" });
    // Staff's own scope still opens it as a staff document would, so the check is the club's, not a general one.
    expect(draftDocumentSchema.safeParse({ schemaVersion: 1, blocks: [{ id: "e", type: "eventList", items: [] }] }).success).toBe(true);
  });

  it("is a strict subset of what staff may add, and every club block starts valid", () => {
    expect(CLUB_BLOCK_TYPES.every((type) => (BUILDER_BLOCK_TYPES as readonly string[]).includes(type))).toBe(true);
    expect(CLUB_BLOCK_TYPES).not.toContain("eventList");
    const ids = new Set<string>();
    const blocks = CLUB_BLOCK_TYPES.map((type) => { const block = newBlock(type, ids); ids.add(block.id); return block; });
    expect(clubDraftDocumentSchema.safeParse({ schemaVersion: 1, blocks }).success).toBe(true);
    expect(clubDraftDocumentSchema.safeParse(starterDocument()).success).toBe(true);
  });

  it("still allows an unfinished link in a club draft, which the test send then refuses", async () => {
    const document = { schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "Go", url: "https://" }] };
    expect((await saveRoute(request(savedBody(document), "PUT"), ctx("club-1", "draft-1"))).status).toBe(200);
    expect((await testSendRoute(request(), ctx("club-1", "draft-1"))).status).toBe(422);
    expect(db.outbox).toHaveLength(0);
  });
});

describe("preview and test send", () => {
  it("keeps the unsubscribe link and the why-you-got-this line in a club preview", async () => {
    const body = await (await previewRoute(request({ subject: "Hi", preheader: "", document: goodDocument }), ctx("club-1"))).json() as { html: string; text: string };
    expect(body.html).toContain("Unsubscribe");
    expect(body.html).toContain("You are receiving this because");
    expect(body.text).toContain("Unsubscribe or change your email preferences:");
  });

  it("sends a test to the signed-in leader's own address only, ignoring any address in the request", async () => {
    const response = await testSendRoute(request({ to: "someone.else@example.test" }), ctx("club-1", "draft-1"));
    expect(response.status).toBe(202);
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]).toMatchObject({ recipientEmail: "director@example.test", recipientKind: "TEST", templateKey: "BLOCK_EMAIL_TEST" });
    expect(db.outbox[0].metadata).toMatchObject({ testedByAccountId: "acct-1", organizationId: "club-1" });
    expect(JSON.stringify(db.outbox[0])).not.toContain("someone.else");
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "MESSAGE_DRAFT_TEST_SENT" }));
  });

  it("never queues anything for the club's people: no route sends a draft", async () => {
    await testSendRoute(request(), ctx("club-1", "draft-1"));
    expect(db.outbox.every((row) => row.recipientKind === "TEST")).toBe(true);
    expect(db.outbox.every((row) => row.recipientEmail === "director@example.test")).toBe(true);
  });

  it("audits without the draft's text and names the club", async () => {
    await saveRoute(request(savedBody(), "PUT"), ctx("club-1", "draft-1"));
    const audit = mocks.writeAuditLog.mock.calls.at(-1)![0];
    expect(audit).toMatchObject({ action: "MESSAGE_DRAFT_UPDATED", entityId: "draft-1", metadata: { organizationId: "club-1", actorAttendeeAccountId: "acct-1" } });
    expect(JSON.stringify(audit)).not.toContain("Tuesday");
  });
});

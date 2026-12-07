import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club-made forms (#2098): who can reach a form and its answers, the director's send, close and Paid, and the parent's
 * single-use link. Synthetic data only: no real names, emails or phone numbers.
 */
const mocks = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
  queryRaw: vi.fn(),
  formCreate: vi.fn(),
  formFindFirst: vi.fn(),
  formFindMany: vi.fn(),
  formUpdate: vi.fn(),
  formUpdateMany: vi.fn(),
  formDeleteMany: vi.fn(),
  formDelete: vi.fn(),
  replyFindFirst: vi.fn(),
  outboxUpdateMany: vi.fn(),
  linkCreate: vi.fn(),
  linkUpdate: vi.fn(),
  linkUpdateMany: vi.fn(),
  linkFindUnique: vi.fn(),
  linkFindFirst: vi.fn(),
  linkFindMany: vi.fn(),
  replyCreate: vi.fn(),
  replyFindMany: vi.fn(),
  replyUpdateMany: vi.fn(),
  chargeFindFirst: vi.fn(),
  chargeFindMany: vi.fn(),
  chargeUpdate: vi.fn(),
  attemptFindFirst: vi.fn(),
  outboxCreate: vi.fn(),
  outboxFindMany: vi.fn(),
  organizationFindUnique: vi.fn(),
  rosterFindFirst: vi.fn(),
  rosterFindMany: vi.fn(),
  configured: vi.fn(),
  platformSettingsFindUnique: vi.fn(),
}));

const client = {
  $queryRaw: mocks.queryRaw,
  clubMadeForm: { create: mocks.formCreate, findFirst: mocks.formFindFirst, findMany: mocks.formFindMany, update: mocks.formUpdate, updateMany: mocks.formUpdateMany, deleteMany: mocks.formDeleteMany, delete: mocks.formDelete },
  clubMadeFormLink: { create: mocks.linkCreate, update: mocks.linkUpdate, updateMany: mocks.linkUpdateMany, findUnique: mocks.linkFindUnique, findFirst: mocks.linkFindFirst, findMany: mocks.linkFindMany },
  clubMadeFormReply: { create: mocks.replyCreate, findMany: mocks.replyFindMany, findFirst: mocks.replyFindFirst, updateMany: mocks.replyUpdateMany },
  clubCharge: { findFirst: mocks.chargeFindFirst, findMany: mocks.chargeFindMany, update: mocks.chargeUpdate },
  clubCardPaymentAttempt: { findFirst: mocks.attemptFindFirst },
  messageOutbox: { create: mocks.outboxCreate, findMany: mocks.outboxFindMany, updateMany: mocks.outboxUpdateMany },
  organization: { findUnique: mocks.organizationFindUnique },
  platformSettings: { findUnique: mocks.platformSettingsFindUnique },
  clubRosterMember: { findFirst: mocks.rosterFindFirst, findMany: mocks.rosterFindMany },
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-club-form-tests", APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: mocks.configured,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@example.test", replyTo: null }),
}));

import { hashOpaqueToken } from "@/modules/access/tokens";
import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { madeFormsLeaderOnly } from "@/modules/club-made-forms/access";
import { prepareClubMadeFormLinkBodyForDelivery, clubMadeFormLinkEmailContent, CLUB_MADE_FORM_LINK_SENTINEL } from "@/modules/club-made-forms/link-email";
import { resolveMadeFormLinkForFill, submitMadeFormViaLink } from "@/modules/club-made-forms/public";
import {
  closeMadeForm,
  createMadeForm,
  deleteMadeFormDraft,
  getMadeFormForEdit,
  getMadeFormTracking,
  listMadeFormRosterChoices,
  listMadeForms,
  revokeMadeFormLink,
  sendMadeForm,
  setMadeFormReplyPaid,
  updateMadeForm,
} from "@/modules/club-made-forms/repository";

const now = new Date("2026-11-10T15:00:00Z");
const director: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-1" } };
// A deputy is the same kind of viewer (`isClubFormsRole` lets DIRECTOR and DEPUTY in), with their own account.
const deputy: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-3" } };
const otherDirector: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-b", actor: { kind: "ATTENDEE", accountId: "acct-9" } };
const areaCoordinator: ClubFormsViewer = { kind: "AREA_COORDINATOR", actor: { kind: "ATTENDEE", accountId: "acct-2" } };
const staff: ClubFormsViewer = { kind: "STAFF", userId: "staff-1", systemAdmin: true, clubsAdministrator: false, sensitiveAnswers: true };
const clubsAdministrator: ClubFormsViewer = { kind: "STAFF", userId: "staff-2", systemAdmin: false, clubsAdministrator: true, sensitiveAnswers: true };
const tltDirector: ClubFormsViewer = { kind: "TLT_DIRECTOR", accountId: "acct-5" };
const staffActingAsDirector: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "STAFF_ACTING", userId: "staff-1", actAsId: "act-1" } };
const outsiders: Array<[string, ClubFormsViewer]> = [
  ["another club's director", otherDirector],
  ["an Area Coordinator", areaCoordinator],
  ["conference staff (system administrator)", staff],
  ["a Clubs Administrator", clubsAdministrator],
  ["the TLT director", tltDirector],
  ["staff acting as the director", staffActingAsDirector],
];

const TOKEN = "T".repeat(43);
const ok = [{ label: "Can you come?", type: "YES_NO", required: true, options: [] }, { label: "T-shirt size", type: "PICK_ONE", required: false, options: ["Small", "Medium"] }];
const input = { name: "Camp-out sign-up", note: "Bring a sleeping bag.", questions: ok };

function formRow(overrides: Record<string, unknown> = {}) {
  return { id: "form-1", organizationId: "club-a", clubYear: "2026-27", name: input.name, note: input.note, questions: ok, status: "OPEN", closedAt: null, createdAt: new Date("2026-11-09T12:00:00Z"), ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.configured.mockReturnValue(true);
  mocks.queryRaw.mockResolvedValue([]);
  mocks.organizationFindUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Riverton Pathfinders" });
  mocks.formFindFirst.mockResolvedValue(formRow());
  mocks.formCreate.mockResolvedValue({ id: "form-1" });
  mocks.formUpdateMany.mockResolvedValue({ count: 1 });
  mocks.linkCreate.mockResolvedValue({ id: "link-1" });
  mocks.linkUpdateMany.mockResolvedValue({ count: 1 });
  mocks.linkFindMany.mockResolvedValue([]);
  mocks.linkFindFirst.mockResolvedValue({ id: "link-1" });
  mocks.outboxCreate.mockResolvedValue({ id: "msg-1" });
  mocks.rosterFindFirst.mockResolvedValue({ id: "member-1" });
  mocks.replyFindMany.mockResolvedValue([]);
  mocks.replyUpdateMany.mockResolvedValue({ count: 1 });
  mocks.chargeFindFirst.mockResolvedValue(null);
  mocks.chargeFindMany.mockResolvedValue([]);
  mocks.attemptFindFirst.mockResolvedValue(null);
  mocks.writeAuditLog.mockResolvedValue(undefined);
});

function rosterChild(id: string, parentEmail = "parent@example.test") {
  return { id, attendeeType: "YOUTH", person: { firstName: "Sam", lastName: "Sample" }, parents: parentEmail ? [{ email: parentEmail }] : [], guardians: [], contact: null };
}

describe("who can reach a club-made form", () => {
  const actions: Array<[string, (viewer: ClubFormsViewer) => Promise<unknown>]> = [
    ["list", (viewer) => listMadeForms(viewer, "club-a")],
    ["create", (viewer) => createMadeForm(viewer, "club-a", input)],
    ["edit a draft", (viewer) => getMadeFormForEdit(viewer, "club-a", "form-1")],
    ["save a draft", (viewer) => updateMadeForm(viewer, "club-a", "form-1", input)],
    ["read the answers page", (viewer) => getMadeFormTracking(viewer, "club-a", "form-1")],
    ["list who it can be sent to", (viewer) => listMadeFormRosterChoices(viewer, "club-a", "form-1")],
    ["send", (viewer) => sendMadeForm(viewer, "club-a", "form-1", { memberIds: ["member-1"] })],
    ["tick Paid", (viewer) => setMadeFormReplyPaid(viewer, "club-a", "form-1", "reply-1", true)],
    ["revoke a link", (viewer) => revokeMadeFormLink(viewer, "club-a", "form-1", "link-1")],
    ["close", (viewer) => closeMadeForm(viewer, "club-a", "form-1")],
    ["delete a draft", (viewer) => deleteMadeFormDraft(viewer, "club-a", "form-1")],
  ];

  for (const [action, run] of actions) {
    for (const [who, viewer] of outsiders) {
      it(`refuses ${who} to ${action}, without touching the database`, async () => {
        await expect(run(viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
        for (const mock of [mocks.formFindFirst, mocks.formFindMany, mocks.formCreate, mocks.replyFindMany, mocks.replyUpdateMany, mocks.linkFindMany, mocks.linkCreate, mocks.outboxCreate]) {
          expect(mock).not.toHaveBeenCalled();
        }
      });
    }
  }

  it("lets the club's director and deputy read the answers page, and no one else's account", async () => {
    mocks.linkFindMany.mockResolvedValue([]);
    for (const viewer of [director, deputy]) {
      await expect(getMadeFormTracking(viewer, "club-a", "form-1", now)).resolves.toMatchObject({ id: "form-1", name: input.name });
    }
    expect(madeFormsLeaderOnly(director, "club-a").actor.accountId).toBe("acct-1");
  });

  it("looks every form up inside the viewer's own club, so another club's form is not found", async () => {
    mocks.formFindFirst.mockResolvedValue(null);
    await expect(getMadeFormTracking(director, "club-a", "form-of-club-b", now)).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    expect(mocks.formFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "form-of-club-b", organizationId: "club-a" } }));
    mocks.formFindFirst.mockResolvedValue(null);
    await expect(sendMadeForm(director, "club-a", "form-of-club-b", { memberIds: ["member-1"] })).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    await expect(closeMadeForm(director, "club-a", "form-of-club-b")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
  });

  it("ties a reply, a link and a paid tick to the club and the form", async () => {
    mocks.replyUpdateMany.mockResolvedValue({ count: 0 });
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "reply-of-b", true, now)).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    expect(mocks.replyUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "reply-of-b", formId: "form-1", organizationId: "club-a" } }));
    mocks.linkFindFirst.mockResolvedValue(null);
    await expect(revokeMadeFormLink(director, "club-a", "form-1", "link-of-b", now)).rejects.toMatchObject({ code: "LINK_NOT_FOUND" });
    expect(mocks.linkFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "link-of-b", formId: "form-1", organizationId: "club-a" } }));
  });
});

describe("saving and editing", () => {
  it("saves a draft with counts and ids in the audit row, never wording", async () => {
    await expect(createMadeForm(director, "club-a", input, now)).resolves.toEqual({ formId: "form-1" });
    expect(mocks.formCreate.mock.calls[0][0].data).toMatchObject({ organizationId: "club-a", clubYear: "2026-27", createdByAccountId: "acct-1" });
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit.metadata).toMatchObject({ organizationId: "club-a", questionCount: 2 });
    expect(JSON.stringify(audit)).not.toContain("T-shirt");
    expect(JSON.stringify(audit)).not.toContain("sleeping bag");
  });

  it("refuses medical and birth-date wording on save, on the server", async () => {
    for (const label of ["Any allergies?", "Date of birth", "Insurance number"]) {
      await expect(createMadeForm(director, "club-a", { ...input, questions: [{ label, type: "SHORT_TEXT", required: false, options: [] }] }, now)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
      await expect(updateMadeForm(director, "club-a", "form-1", { ...input, questions: [{ label, type: "SHORT_TEXT", required: false, options: [] }] })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    }
    expect(mocks.formCreate).not.toHaveBeenCalled();
    expect(mocks.formUpdateMany).not.toHaveBeenCalled();
  });

  it("locks the questions once the form has been sent", async () => {
    mocks.formUpdateMany.mockResolvedValue({ count: 0 });
    await expect(updateMadeForm(director, "club-a", "form-1", input)).rejects.toMatchObject({ code: "MADE_FORM_LOCKED" });
    expect(mocks.formUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "form-1", organizationId: "club-a", status: "DRAFT" } }));
  });
});

describe("sending", () => {
  const send = (overrides: Record<string, unknown> = {}, options = {}) => sendMadeForm(director, "club-a", "form-1", { memberIds: ["member-1"], ...overrides }, options, now);

  it("gives each family its own link and email, with a sentinel and no token or answer in the email", async () => {
    mocks.rosterFindMany.mockResolvedValue([rosterChild("member-1")]);
    mocks.linkFindMany.mockResolvedValue([]);
    mocks.platformSettingsFindUnique.mockResolvedValueOnce({ productName: "Example Events" });
    const result = await send();
    expect(result.sent).toBe(1);
    expect(result.messageIds).toEqual(["msg-1"]);
    const message = mocks.outboxCreate.mock.calls[0][0].data;
    expect(message.templateKey).toBe("CLUB_MADE_FORM_LINK");
    expect(message.bodyTextSnapshot).toContain(CLUB_MADE_FORM_LINK_SENTINEL);
    expect(message.bodyTextSnapshot).toMatch(/\n\nExample Events$/);
    expect(message.bodyTextSnapshot).toContain("Riverton Pathfinders has asked you to fill in this form: Camp-out sign-up.");
    expect(JSON.stringify(mocks.linkCreate.mock.calls[0][0])).not.toContain("tokenHash");
    // The first send locks the questions.
    expect(mocks.formUpdateMany).toHaveBeenCalledWith({ where: { id: "form-1", status: "DRAFT" }, data: { status: "OPEN", clubYear: "2026-27" } });
    const audit = mocks.writeAuditLog.mock.calls.at(-1)![0];
    expect(JSON.stringify(audit)).not.toContain("parent@example.test");
  });

  it("refuses refused wording on send even for a form saved before the rule", async () => {
    mocks.formFindFirst.mockResolvedValue(formRow({ questions: [{ label: "Does your child have allergies?", type: "YES_NO", required: false, options: [] }] }));
    mocks.rosterFindMany.mockResolvedValue([rosterChild("member-1")]);
    await expect(send()).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(mocks.linkCreate).not.toHaveBeenCalled();
    expect(mocks.outboxCreate).not.toHaveBeenCalled();
  });

  it("does not send a closed form", async () => {
    mocks.formFindFirst.mockResolvedValue(formRow({ status: "CLOSED" }));
    await expect(send()).rejects.toMatchObject({ code: "MADE_FORM_CLOSED" });
    expect(mocks.linkCreate).not.toHaveBeenCalled();
  });

  it("skips a family that answered or has a live link, unless resending, and never resends to one that answered", async () => {
    mocks.rosterFindMany.mockResolvedValue([rosterChild("member-1"), rosterChild("member-2", "other@example.test"), rosterChild("member-3", "third@example.test")]);
    const held = [
      { rosterMemberId: "member-1", status: "USED", expiresAt: new Date("2026-12-01") },
      { rosterMemberId: "member-2", status: "OPEN", expiresAt: new Date("2026-12-01") },
    ];
    // The database answers for the members asked about, as the real query does.
    mocks.linkFindMany.mockImplementation(async ({ where }: { where: { rosterMemberId: string | { in: string[] } } }) => (
      held.filter((link) => (typeof where.rosterMemberId === "string" ? link.rosterMemberId === where.rosterMemberId : where.rosterMemberId.in.includes(link.rosterMemberId)))
    ));
    const result = await send({ memberIds: ["member-1", "member-2", "member-3"] });
    expect(result.results.map((entry) => entry.outcome)).toEqual(["ALREADY_ANSWERED", "ALREADY_SENT", "SENT"]);
    const resent = await send({ memberIds: ["member-1", "member-2"], resend: true });
    expect(resent.results.map((entry) => entry.outcome)).toEqual(["ALREADY_ANSWERED", "SENT"]);
  });

  const adult = (id: string, own: { contact?: string; person?: string } = {}) => ({
    id, attendeeType: "STAFF", person: { firstName: "Alex", lastName: "Adult", normalizedEmail: own.person ?? null }, parents: [], guardians: [], contact: own.contact ? { email: own.contact } : null,
  });

  it("explains members who can't be sent to, with no address", async () => {
    mocks.rosterFindMany.mockResolvedValue([rosterChild("member-1", ""), adult("member-2")]);
    const result = await send({ memberIds: ["member-1", "member-2", "member-gone"] });
    expect(result.results.map((entry) => entry.outcome)).toEqual(["NO_PARENT_EMAIL", "NO_EMAIL", "NOT_FOUND"]);
    expect(JSON.stringify(result)).not.toContain("@");
  });

  it("sends an adult their own link at their own email, and a child's at the parent's", async () => {
    mocks.rosterFindMany.mockResolvedValue([adult("member-2", { contact: "Adult@Example.test" }), adult("member-3", { person: "person@example.test" }), rosterChild("member-1")]);
    const result = await send({ memberIds: ["member-1", "member-2", "member-3"] });
    expect(result.results.map((entry) => entry.outcome)).toEqual(["SENT", "SENT", "SENT"]);
    expect(mocks.outboxCreate.mock.calls.map((call) => call[0].data.recipientEmail).sort()).toEqual(["adult@example.test", "parent@example.test", "person@example.test"]);
  });

  it("charges one address once when a parent and an adult share it", async () => {
    mocks.rosterFindMany.mockResolvedValue([rosterChild("member-1", "shared@example.test"), rosterChild("member-2", "shared@example.test"), adult("member-3", { contact: "shared@example.test" })]);
    const seen: Array<[string, number]> = [];
    await send({ memberIds: ["member-1", "member-2", "member-3"] }, { allowRecipient: async (email: string, size: number) => { seen.push([email, size]); return { allowed: true as const }; } });
    expect(seen).toEqual([["shared@example.test", 3]]);
  });

  it("applies the per-address limit before any link is made", async () => {
    mocks.rosterFindMany.mockResolvedValue([rosterChild("member-1")]);
    const result = await send({}, { allowRecipient: async () => ({ allowed: false as const, reason: "ADDRESS" as const }) });
    expect(result.results[0].outcome).toBe("RATE_LIMITED");
    expect(mocks.linkCreate).not.toHaveBeenCalled();
  });

  it("looks the roster up inside the club and the form's year", async () => {
    mocks.rosterFindMany.mockResolvedValue([]);
    await send();
    expect(mocks.rosterFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "club-a", clubYear: "2026-27" }) }));
  });
});

describe("the send picker", () => {
  it("lists children and adults with yes/no email flags and never an address", async () => {
    mocks.rosterFindMany.mockResolvedValue([
      rosterChild("member-1"),
      rosterChild("member-2", ""),
      { id: "member-3", attendeeType: "STAFF", person: { firstName: "Ada", lastName: "Leader", normalizedEmail: "ada@example.test" }, parents: [], guardians: [], contact: null },
      { id: "member-4", attendeeType: "ADULT", person: { firstName: "Ben", lastName: "Helper", normalizedEmail: null }, parents: [], guardians: [], contact: null },
    ]);
    mocks.linkFindMany.mockResolvedValue([]);
    const choices = await listMadeFormRosterChoices(director, "club-a", "form-1");
    const byId = Object.fromEntries(choices.map((choice) => [choice.id, choice]));
    expect(byId["member-1"]).toMatchObject({ adult: false, hasEmail: true });
    expect(byId["member-2"]).toMatchObject({ adult: false, hasEmail: false });
    expect(byId["member-3"]).toMatchObject({ adult: true, hasEmail: true });
    expect(byId["member-4"]).toMatchObject({ adult: true, hasEmail: false });
    expect(JSON.stringify(choices)).not.toContain("@");
  });
});

describe("first send and deleting a draft", () => {
  it("puts a draft in the year it is first sent in", async () => {
    mocks.formFindFirst.mockResolvedValue(formRow({ status: "DRAFT", clubYear: "2025-26" }));
    mocks.rosterFindMany.mockResolvedValue([rosterChild("member-1")]);
    mocks.linkFindMany.mockResolvedValue([]);
    await sendMadeForm(director, "club-a", "form-1", { memberIds: ["member-1"] }, {}, now);
    expect(mocks.rosterFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ clubYear: "2026-27" }) }));
    expect(mocks.formUpdateMany).toHaveBeenCalledWith({ where: { id: "form-1", status: "DRAFT" }, data: { status: "OPEN", clubYear: "2026-27" } });
    expect(mocks.linkCreate.mock.calls[0][0].data.clubYear).toBe("2026-27");
  });

  it("deletes a never-sent draft with ids only in the audit row", async () => {
    mocks.formFindFirst.mockResolvedValue(formRow({ status: "DRAFT" }));
    mocks.linkFindFirst.mockResolvedValue(null);
    mocks.replyFindFirst.mockResolvedValue(null);
    mocks.linkFindMany.mockResolvedValue([]);
    await expect(deleteMadeFormDraft(director, "club-a", "form-1")).resolves.toEqual({ formId: "form-1" });
    expect(mocks.formDelete).toHaveBeenCalledWith({ where: { id: "form-1" } });
    expect(mocks.outboxUpdateMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog.mock.calls[0][0].action).toBe("CLUB_MADE_FORM_DRAFT_DELETED");
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls[0][0])).not.toContain("Camp-out");
  });

  it("deletes a sent form nobody has answered, cancelling link emails still waiting (#2146)", async () => {
    mocks.formFindFirst.mockResolvedValue(formRow({ status: "OPEN" }));
    mocks.linkFindFirst.mockResolvedValue(null);
    mocks.replyFindFirst.mockResolvedValue(null);
    mocks.linkFindMany.mockResolvedValue([{ messageId: "msg-1" }, { messageId: null }]);
    await expect(deleteMadeFormDraft(director, "club-a", "form-1")).resolves.toEqual({ formId: "form-1" });
    // The form's row and every link are locked before anything is checked.
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
    expect(mocks.queryRaw.mock.calls[0][0].join("")).toContain("FOR NO KEY UPDATE");
    expect(mocks.outboxUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["msg-1"] }, status: "PENDING" } }));
    expect(mocks.formDelete).toHaveBeenCalledWith({ where: { id: "form-1" } });
    expect(mocks.writeAuditLog.mock.calls[0][0]).toMatchObject({ action: "CLUB_MADE_FORM_DELETED", metadata: { withdrawnLinks: 2 } });
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls[0][0])).not.toContain("example.test");
  });

  it("refuses to delete a form someone answered, and another club's form is not found", async () => {
    mocks.formFindFirst.mockResolvedValue(formRow({ status: "OPEN" }));
    mocks.replyFindFirst.mockResolvedValue({ id: "reply-1" });
    await expect(deleteMadeFormDraft(director, "club-a", "form-1")).rejects.toMatchObject({ code: "MADE_FORM_LOCKED" });
    mocks.replyFindFirst.mockResolvedValue(null);
    mocks.linkFindFirst.mockResolvedValue({ id: "link-1" });
    await expect(deleteMadeFormDraft(director, "club-a", "form-1")).rejects.toMatchObject({ code: "MADE_FORM_LOCKED" });
    expect(mocks.formDelete).not.toHaveBeenCalled();
    mocks.formFindFirst.mockResolvedValue(null);
    await expect(deleteMadeFormDraft(director, "club-a", "form-of-b")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
  });
});

describe("tracking, Paid and closing", () => {
  it("reports answered, waiting and expired, totals and each reply, never an address", async () => {
    mocks.linkFindMany.mockResolvedValue([
      { id: "l1", messageId: null, rosterMemberId: "m1", status: "USED", expiresAt: new Date("2026-12-01"), usedAt: now, revokedAt: null, createdAt: now, rosterMember: { person: { firstName: "Alex", lastName: "Sample" } } },
      { id: "l2", messageId: null, rosterMemberId: "m2", status: "OPEN", expiresAt: new Date("2026-12-01"), usedAt: null, revokedAt: null, createdAt: now, rosterMember: { person: { firstName: "Blake", lastName: "Sample" } } },
      { id: "l3", messageId: null, rosterMemberId: "m3", status: "REVOKED", expiresAt: new Date("2026-12-01"), usedAt: null, revokedAt: now, createdAt: now, rosterMember: { person: { firstName: "Casey", lastName: "Sample" } } },
    ]);
    mocks.replyFindMany.mockResolvedValue([{ id: "r1", linkId: "l1", answers: { q_1: "Yes", q_2: "Small" }, submittedAt: now, paidAt: null }]);
    const tracking = await getMadeFormTracking(director, "club-a", "form-1", now);
    expect(tracking.counts).toEqual({ ANSWERED: 1, WAITING: 1, EXPIRED: 1 });
    expect(tracking.totals[0].counts).toEqual([{ option: "Yes", count: 1 }, { option: "No", count: 0 }]);
    expect(tracking.members[0].reply).toMatchObject({ id: "r1", paid: false, rows: [{ label: "Can you come?", value: "Yes" }, { label: "T-shirt size", value: "Small" }] });
    expect(JSON.stringify(tracking)).not.toContain("recipientEmail");
    expect(mocks.replyFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { formId: "form-1", organizationId: "club-a" } }));
  });

  it("ticks and clears Paid by hand", async () => {
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "r1", true, now)).resolves.toEqual({ paid: true, reopened: false });
    expect(mocks.replyUpdateMany.mock.calls[0][0].data).toEqual({ paidAt: now, paidByAccountId: "acct-1" });
    await setMadeFormReplyPaid(director, "club-a", "form-1", "r1", false, now);
    expect(mocks.replyUpdateMany.mock.calls[1][0].data).toEqual({ paidAt: null, paidByAccountId: null });
  });

  it("closing stops every open link and keeps the answers", async () => {
    mocks.linkUpdateMany.mockResolvedValue({ count: 3 });
    await expect(closeMadeForm(director, "club-a", "form-1", now)).resolves.toEqual({ closedLinks: 3 });
    expect(mocks.formUpdate).toHaveBeenCalledWith({ where: { id: "form-1" }, data: { status: "CLOSED", closedAt: now } });
    expect(mocks.linkUpdateMany).toHaveBeenCalledWith({ where: { formId: "form-1", status: "OPEN" }, data: { status: "REVOKED", revokedAt: now } });
    expect(mocks.replyUpdateMany).not.toHaveBeenCalled();
  });
});

describe("the parent's private link", () => {
  const openLink = (overrides: Record<string, unknown> = {}) => ({
    id: "link-1",
    status: "OPEN",
    expiresAt: new Date("2026-11-20T00:00:00Z"),
    organizationId: "club-a",
    formId: "form-1",
    rosterMemberId: "member-1",
    rosterMember: { status: "ACTIVE", person: { firstName: "Sam", lastName: "Sample" } },
    organization: { name: "Riverton Pathfinders", isActive: true, type: "CLUB" },
    form: { id: "form-1", organizationId: "club-a", name: input.name, note: input.note, questions: ok, status: "OPEN" },
    ...overrides,
  });

  it("shows only that form: the club, the form, the note, the child from the roster and the questions", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink());
    const view = await resolveMadeFormLinkForFill(TOKEN, now);
    expect(view).toMatchObject({ clubName: "Riverton Pathfinders", formName: input.name, note: input.note, childName: "Sam Sample" });
    expect(view.definition.sections[0].fields).toHaveLength(2);
    expect(mocks.linkFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash: hashOpaqueToken(TOKEN) } }));
    expect(JSON.stringify(view)).not.toContain("recipientEmail");
  });

  it("gives one answer for a link that can't be used", async () => {
    const cases: Array<[string, unknown]> = [
      ["unknown", null],
      ["used", openLink({ status: "USED" })],
      ["revoked", openLink({ status: "REVOKED" })],
      ["expired", openLink({ expiresAt: new Date("2026-11-10T14:00:00Z") })],
      ["draft form", openLink({ form: { ...openLink().form, status: "DRAFT" } })],
      ["closed form", openLink({ form: { ...openLink().form, status: "CLOSED" } })],
      ["form of another club", openLink({ form: { ...openLink().form, organizationId: "club-b" } })],
      ["child removed from the roster", openLink({ rosterMember: { status: "REMOVED", person: { firstName: "Sam", lastName: "Sample" } } })],
      ["child no longer linked", openLink({ rosterMember: null })],
      ["inactive club", openLink({ organization: { name: "x", isActive: false, type: "CLUB" } })],
    ];
    for (const [name, row] of cases) {
      mocks.linkFindUnique.mockResolvedValue(row);
      await expect(resolveMadeFormLinkForFill(TOKEN, now), name).rejects.toMatchObject({ code: "LINK_UNAVAILABLE", message: "This private link is invalid or no longer active." });
      await expect(submitMadeFormViaLink(TOKEN, { q_1: "Yes" }, now), name).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    }
    await expect(resolveMadeFormLinkForFill("short", now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    expect(mocks.replyCreate).not.toHaveBeenCalled();
  });

  it("stores the answers once, on this form and club only, and drops keys the form doesn't have", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink());
    await expect(submitMadeFormViaLink(TOKEN, { q_1: "Yes", q_2: "Small", organizationId: "club-b", q_77: "x" }, now)).resolves.toMatchObject({ confirmationMessage: expect.any(String) });
    expect(mocks.linkUpdateMany).toHaveBeenCalledWith({
      where: { id: "link-1", tokenHash: hashOpaqueToken(TOKEN), status: "OPEN", expiresAt: { gt: now } },
      data: { status: "USED", usedAt: now },
    });
    const data = mocks.replyCreate.mock.calls[0][0].data;
    expect(data).toMatchObject({ formId: "form-1", organizationId: "club-a", linkId: "link-1", rosterMemberId: "member-1", answers: { q_1: "Yes", q_2: "Small" } });
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(JSON.stringify(audit)).not.toContain("Small");
  });

  it("refuses a second answer when the link was spent first", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink());
    mocks.linkUpdateMany.mockResolvedValue({ count: 0 });
    await expect(submitMadeFormViaLink(TOKEN, { q_1: "Yes" }, now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    expect(mocks.replyCreate).not.toHaveBeenCalled();
  });

  it("refuses answers that miss a required question or pick a choice that isn't offered", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink());
    await expect(submitMadeFormViaLink(TOKEN, { q_2: "Small" }, now)).rejects.toBeInstanceOf(ClubFormError);
    await expect(submitMadeFormViaLink(TOKEN, { q_1: "Yes", q_2: "XXL" }, now)).rejects.toBeInstanceOf(ClubFormError);
    expect(mocks.linkUpdateMany).not.toHaveBeenCalled();
  });
});

describe("the link email", () => {
  it("names the club and the form and holds no answer", () => {
    const content = clubMadeFormLinkEmailContent({ clubName: "Riverton Pathfinders", formName: "Camp-out sign-up", days: 14, expiresOn: "November 24, 2026", productName: "Example Events" });
    expect(content.bodyText).toContain("Riverton Pathfinders has asked you to fill in this form: Camp-out sign-up.");
    expect(content.bodyText).toContain(CLUB_MADE_FORM_LINK_SENTINEL);
  });

  it("names the person the link is for, so a parent of several children can tell the emails apart (#2146)", () => {
    const content = clubMadeFormLinkEmailContent({ clubName: "Riverton Pathfinders", formName: "Camp-out sign-up", days: 14, expiresOn: "November 24, 2026", productName: "Example Events", personName: "Riley Sample" });
    expect(content.subject).toBe("Camp-out sign-up for Riley Sample from Riverton Pathfinders");
    expect(content.bodyText).toContain("fill in this form for Riley Sample: Camp-out sign-up.");
    expect(content.bodyText).toContain("This link is for Riley Sample only. Each person gets their own email and link.");
  });

  it("mints the token at delivery and stores only its hash", async () => {
    mocks.linkFindUnique.mockResolvedValue({ id: "link-1", status: "OPEN", expiresAt: new Date("2026-11-20T00:00:00Z") });
    const prepared = await prepareClubMadeFormLinkBodyForDelivery({ messageId: "msg-1", bodyText: `Open:\n${CLUB_MADE_FORM_LINK_SENTINEL}`, now });
    const url = prepared.bodyText.split("\n")[1];
    expect(url).toMatch(/^https:\/\/events\.imsda\.test\/club-made-forms\/[A-Za-z0-9_-]{20,}$/);
    const token = url.split("/").pop()!;
    expect(mocks.linkUpdateMany.mock.calls[0][0].data).toEqual({ tokenHash: hashOpaqueToken(token) });
    expect(JSON.stringify(mocks.linkUpdateMany.mock.calls)).not.toContain(token);
  });

  it("won't deliver a link that was withdrawn, used or expired", async () => {
    for (const row of [null, { id: "l", status: "REVOKED", expiresAt: new Date("2026-11-20") }, { id: "l", status: "OPEN", expiresAt: new Date("2026-11-01") }]) {
      mocks.linkFindUnique.mockResolvedValue(row);
      await expect(prepareClubMadeFormLinkBodyForDelivery({ messageId: "msg-1", bodyText: CLUB_MADE_FORM_LINK_SENTINEL, now })).rejects.toThrow(/can't be delivered/);
    }
  });
});

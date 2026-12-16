import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club-made forms, second half (#2099): copy a form, start one from a conference sample, manage the samples, and the
 * answer-free "someone answered" email. Synthetic data only.
 */
const mocks = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
  formCreate: vi.fn(),
  formFindFirst: vi.fn(),
  formUpdate: vi.fn(),
  sampleFindFirst: vi.fn(),
  sampleFindMany: vi.fn(),
  sampleFindUnique: vi.fn(),
  sampleCreate: vi.fn(),
  sampleAggregate: vi.fn(),
  sampleUpdateMany: vi.fn(),
  sampleDeleteMany: vi.fn(),
  linkUpdateMany: vi.fn(),
  linkFindUnique: vi.fn(),
  replyCreate: vi.fn(),
  outboxCreate: vi.fn(),
  outboxFindMany: vi.fn(),
  organizationFindUnique: vi.fn(),
  platformSettingsFindUnique: vi.fn(),
  processQueue: vi.fn(),
  configured: vi.fn(),
}));

const client = {
  clubMadeForm: { create: mocks.formCreate, findFirst: mocks.formFindFirst, update: mocks.formUpdate },
  clubMadeFormSample: {
    findFirst: mocks.sampleFindFirst, findMany: mocks.sampleFindMany, findUnique: mocks.sampleFindUnique, create: mocks.sampleCreate,
    aggregate: mocks.sampleAggregate, updateMany: mocks.sampleUpdateMany, deleteMany: mocks.sampleDeleteMany,
  },
  clubsAdministratorGrant: { findFirst: async () => null },
  clubMadeFormLink: { updateMany: mocks.linkUpdateMany, findUnique: mocks.linkFindUnique },
  clubMadeFormReply: { create: mocks.replyCreate },
  messageOutbox: { create: mocks.outboxCreate, findMany: mocks.outboxFindMany },
  organization: { findUnique: mocks.organizationFindUnique },
  platformSettings: { findUnique: mocks.platformSettingsFindUnique },
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-club-form-tests", APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/communications/account-email", () => ({
  AccountEmailNotConfiguredError: class AccountEmailNotConfiguredError extends Error {},
  isAccountEmailConfigured: mocks.configured,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.processQueue }));

import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { copyMadeForm, madeFormCopyName, startMadeFormFromSample } from "@/modules/club-made-forms/copy";
import { submitMadeFormViaLink } from "@/modules/club-made-forms/public";
import { clubMadeFormReplyContent, getMadeFormReplyAlertEmails, setMadeFormReplyAlertEmails } from "@/modules/club-made-forms/reply-alert";
import {
  createMadeFormSample,
  deleteMadeFormSample,
  listActiveMadeFormSamples,
  listMadeFormSamplesForAdmin,
  setMadeFormSampleActive,
  updateMadeFormSample,
} from "@/modules/club-made-forms/samples";

const now = new Date("2026-11-10T15:00:00Z");
const director: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-1" } };
const deputy: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-3" } };
const otherDirector: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-b", actor: { kind: "ATTENDEE", accountId: "acct-9" } };
const staffActing: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "STAFF_ACTING", userId: "staff-1", actAsId: "act-1" } };
const staff: ClubFormsViewer = { kind: "STAFF", userId: "staff-1", systemAdmin: true, clubsAdministrator: false, sensitiveAnswers: true };
const outsiders: Array<[string, ClubFormsViewer]> = [["another club's director", otherDirector], ["staff acting as the director", staffActing], ["a system administrator", staff]];

const admin = { id: "admin-1", globalRole: "SYSTEM_ADMIN" };
const notAdmin = { id: "staff-9", globalRole: "STAFF" };

const questions = [
  { label: "Can you come?", type: "YES_NO", required: true, options: [] },
  { label: "Shirt size", type: "PICK_ONE", required: false, options: ["Small", "Medium"] },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.configured.mockReturnValue(true);
  mocks.organizationFindUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Riverton Pathfinders" });
  mocks.formCreate.mockResolvedValue({ id: "form-new" });
  mocks.sampleCreate.mockResolvedValue({ id: "sample-new" });
  mocks.sampleAggregate.mockResolvedValue({ _max: { sortOrder: 30 } });
  mocks.sampleUpdateMany.mockResolvedValue({ count: 1 });
  mocks.sampleDeleteMany.mockResolvedValue({ count: 1 });
  mocks.outboxFindMany.mockResolvedValue([]);
  mocks.outboxCreate.mockResolvedValue({ id: "msg-1" });
  mocks.processQueue.mockResolvedValue(undefined);
  mocks.writeAuditLog.mockResolvedValue(undefined);
});

describe("copy a club-made form (#2099)", () => {
  const source = { name: "Camp-out sign-up", note: "Bring a sleeping bag.", questions };

  it("makes a new draft owned by the same club with 'Copy of' the name, the same note and questions, and the current club year", async () => {
    mocks.formFindFirst.mockResolvedValue(source);
    await expect(copyMadeForm(director, "club-a", "form-1", now)).resolves.toEqual({ formId: "form-new" });
    expect(mocks.formFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "form-1", organizationId: "club-a" } }));
    expect(mocks.formCreate.mock.calls[0][0].data).toEqual({
      organizationId: "club-a",
      clubYear: "2026-27",
      name: "Copy of Camp-out sign-up",
      note: "Bring a sleeping bag.",
      questions,
      createdByAccountId: "acct-1",
    });
    // No status, links, replies or alert addresses are carried: the row starts as a draft with an empty list by default.
    expect(Object.keys(mocks.formCreate.mock.calls[0][0].data)).not.toContain("replyAlertEmails");
    expect(Object.keys(mocks.formCreate.mock.calls[0][0].data)).not.toContain("status");
  });

  it("works for a deputy and for a form of any status or year", async () => {
    mocks.formFindFirst.mockResolvedValue(source);
    await expect(copyMadeForm(deputy, "club-a", "form-old", new Date("2027-09-01T15:00:00Z"))).resolves.toEqual({ formId: "form-new" });
    expect(mocks.formCreate.mock.calls[0][0].data.clubYear).toBe("2027-28");
    expect(mocks.formFindFirst.mock.calls[0][0].where).not.toHaveProperty("status");
  });

  it("cuts the new name to the 80 character limit", () => {
    expect(madeFormCopyName("A".repeat(80))).toHaveLength(80);
    expect(madeFormCopyName("A".repeat(80)).startsWith("Copy of AAA")).toBe(true);
    expect(madeFormCopyName("Shirt sizes")).toBe("Copy of Shirt sizes");
  });

  it("is independent: the copy holds its own questions, so a later edit of the source can't change it", async () => {
    mocks.formFindFirst.mockResolvedValue(source);
    await copyMadeForm(director, "club-a", "form-1", now);
    const copied = mocks.formCreate.mock.calls[0][0].data.questions as typeof questions;
    source.questions[0].label = "Changed later";
    expect(copied[0].label).toBe("Can you come?");
    source.questions[0].label = "Can you come?";
  });

  it("treats another club's form as not found", async () => {
    mocks.formFindFirst.mockResolvedValue(null);
    await expect(copyMadeForm(director, "club-a", "form-of-club-b", now)).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    expect(mocks.formCreate).not.toHaveBeenCalled();
  });

  it.each(outsiders)("refuses %s", async (_name, viewer) => {
    mocks.formFindFirst.mockResolvedValue(source);
    await expect(copyMadeForm(viewer, "club-a", "form-1", now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.formFindFirst).not.toHaveBeenCalled();
    expect(mocks.formCreate).not.toHaveBeenCalled();
  });

  it("refuses with a plain message when the stored form no longer passes today's rules", async () => {
    mocks.formFindFirst.mockResolvedValue({ ...source, questions: [{ label: "What is the child's allergy?", type: "SHORT_TEXT", required: false, options: [] }] });
    await expect(copyMadeForm(director, "club-a", "form-1", now)).rejects.toMatchObject({ code: "MADE_FORM_NOT_COPYABLE", message: expect.stringContaining("can't be copied") });
    mocks.formFindFirst.mockResolvedValue({ ...source, questions: "not a list" });
    await expect(copyMadeForm(director, "club-a", "form-1", now)).rejects.toMatchObject({ code: "MADE_FORM_NOT_COPYABLE" });
    expect(mocks.formCreate).not.toHaveBeenCalled();
  });

  it("audits ids and a count, never the questions", async () => {
    mocks.formFindFirst.mockResolvedValue(source);
    await copyMadeForm(director, "club-a", "form-1", now);
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "CLUB_MADE_FORM_COPIED", entityId: "form-new", metadata: expect.objectContaining({ organizationId: "club-a", sourceFormId: "form-1", questionCount: 2 }) });
    expect(JSON.stringify(audit)).not.toContain("Can you come");
    expect(JSON.stringify(audit)).not.toContain("Camp-out");
  });
});

describe("start from a sample (#2099)", () => {
  const sample = { name: "Shirt sizes", note: "Pick a size.", questions };

  it("makes an independent draft owned by the club from an active sample", async () => {
    mocks.sampleFindFirst.mockResolvedValue(sample);
    await expect(startMadeFormFromSample(director, "club-a", "sample-1", now)).resolves.toEqual({ formId: "form-new" });
    expect(mocks.sampleFindFirst.mock.calls[0][0].where).toEqual({ id: "sample-1", isActive: true });
    expect(mocks.formCreate.mock.calls[0][0].data).toEqual({ organizationId: "club-a", clubYear: "2026-27", name: "Shirt sizes", note: "Pick a size.", questions, createdByAccountId: "acct-1" });
    expect(mocks.writeAuditLog.mock.calls[0][0]).toMatchObject({ action: "CLUB_MADE_FORM_STARTED_FROM_SAMPLE", metadata: expect.objectContaining({ sampleId: "sample-1" }) });
  });

  it("refuses a hidden or missing sample", async () => {
    mocks.sampleFindFirst.mockResolvedValue(null);
    await expect(startMadeFormFromSample(director, "club-a", "sample-hidden", now)).rejects.toMatchObject({ code: "MADE_FORM_SAMPLE_NOT_FOUND" });
    expect(mocks.formCreate).not.toHaveBeenCalled();
  });

  it.each(outsiders)("refuses %s", async (_name, viewer) => {
    mocks.sampleFindFirst.mockResolvedValue(sample);
    await expect(startMadeFormFromSample(viewer, "club-a", "sample-1", now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.formCreate).not.toHaveBeenCalled();
  });

  it("refuses a sample that no longer passes the form rules", async () => {
    mocks.sampleFindFirst.mockResolvedValue({ ...sample, questions: [{ label: "Insurance number", type: "SHORT_TEXT", required: false, options: [] }] });
    await expect(startMadeFormFromSample(director, "club-a", "sample-1", now)).rejects.toMatchObject({ code: "MADE_FORM_NOT_COPYABLE" });
  });

  it("lists active samples for a director only", async () => {
    mocks.sampleFindMany.mockResolvedValue([{ id: "sample-1", ...sample }, { id: "sample-bad", name: "Broken", note: "", questions: "x" }]);
    await expect(listActiveMadeFormSamples(director, "club-a")).resolves.toEqual([{ id: "sample-1", name: "Shirt sizes", note: "Pick a size.", questionCount: 2 }]);
    expect(mocks.sampleFindMany.mock.calls[0][0].where).toEqual({ isActive: true });
    for (const [, viewer] of outsiders) await expect(listActiveMadeFormSamples(viewer, "club-a")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("managing the samples (#2099)", () => {
  const input = { name: "Camp-out sign-up", note: "", questions };

  it("lets a system administrator add, edit, hide, show and delete with the form rules applied", async () => {
    await expect(createMadeFormSample(admin, input)).resolves.toEqual({ sampleId: "sample-new" });
    expect(mocks.sampleCreate.mock.calls[0][0].data).toMatchObject({ name: "Camp-out sign-up", sortOrder: 40, updatedByUserId: "admin-1" });
    await expect(updateMadeFormSample(admin, "sample-1", input)).resolves.toEqual({ sampleId: "sample-1" });
    await expect(setMadeFormSampleActive(admin, "sample-1", false)).resolves.toEqual({ isActive: false });
    expect(mocks.sampleUpdateMany.mock.calls.at(-1)?.[0].data).toMatchObject({ isActive: false });
    await expect(setMadeFormSampleActive(admin, "sample-1", true)).resolves.toEqual({ isActive: true });
    await expect(deleteMadeFormSample(admin, "sample-1")).resolves.toEqual({ sampleId: "sample-1" });
    expect(mocks.writeAuditLog.mock.calls.map(([entry]) => entry.action)).toEqual([
      "CLUB_MADE_FORM_SAMPLE_CREATED", "CLUB_MADE_FORM_SAMPLE_UPDATED", "CLUB_MADE_FORM_SAMPLE_HIDDEN", "CLUB_MADE_FORM_SAMPLE_SHOWN", "CLUB_MADE_FORM_SAMPLE_DELETED",
    ]);
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain("Can you come");
  });

  it("refuses refused wording on save, as for a club's own form", async () => {
    await expect(createMadeFormSample(admin, { ...input, questions: [{ label: "Child's birth date", type: "DATE", required: false, options: [] }] })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(updateMadeFormSample(admin, "sample-1", { ...input, questions: [] })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(mocks.sampleCreate).not.toHaveBeenCalled();
  });

  it("refuses everyone but a system administrator, including a club director", async () => {
    const actions = [
      () => listMadeFormSamplesForAdmin(notAdmin),
      () => createMadeFormSample(notAdmin, input),
      () => updateMadeFormSample(notAdmin, "sample-1", input),
      () => setMadeFormSampleActive(notAdmin, "sample-1", false),
      () => deleteMadeFormSample(notAdmin, "sample-1"),
    ];
    for (const action of actions) await expect(action()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.sampleCreate).not.toHaveBeenCalled();
    expect(mocks.sampleUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sampleDeleteMany).not.toHaveBeenCalled();
  });

  it("says not found for a sample that isn't there", async () => {
    mocks.sampleUpdateMany.mockResolvedValue({ count: 0 });
    mocks.sampleDeleteMany.mockResolvedValue({ count: 0 });
    await expect(updateMadeFormSample(admin, "nope", input)).rejects.toMatchObject({ code: "MADE_FORM_SAMPLE_NOT_FOUND" });
    await expect(setMadeFormSampleActive(admin, "nope", true)).rejects.toMatchObject({ code: "MADE_FORM_SAMPLE_NOT_FOUND" });
    await expect(deleteMadeFormSample(admin, "nope")).rejects.toMatchObject({ code: "MADE_FORM_SAMPLE_NOT_FOUND" });
  });
});

describe("the reply-alert addresses (#2099)", () => {
  beforeEach(() => {
    mocks.formFindFirst.mockResolvedValue({ id: "form-1", replyAlertEmails: [] });
    mocks.formUpdate.mockResolvedValue({});
  });

  it("saves up to ten addresses, lower-cased and without duplicates, on any status", async () => {
    await expect(setMadeFormReplyAlertEmails(director, "club-a", "form-1", "Leader@Example.test\nleader@example.test\n second@example.test ; third@example.test")).resolves.toEqual({
      emails: ["leader@example.test", "second@example.test", "third@example.test"],
    });
    expect(mocks.formUpdate.mock.calls[0][0].data).toEqual({ replyAlertEmails: ["leader@example.test", "second@example.test", "third@example.test"] });
    // Looked up by club only: no status filter, so a sent or closed form can change its list too.
    expect(mocks.formFindFirst.mock.calls[0][0].where).toEqual({ id: "form-1", organizationId: "club-a" });
  });

  it("allows ten and refuses an eleventh", async () => {
    const ten = Array.from({ length: 10 }, (_, index) => `person${index}@example.test`);
    await expect(setMadeFormReplyAlertEmails(director, "club-a", "form-1", ten)).resolves.toMatchObject({ emails: ten });
    await expect(setMadeFormReplyAlertEmails(director, "club-a", "form-1", [...ten, "person10@example.test"])).rejects.toMatchObject({ code: "VALIDATION_FAILED", message: "Add at most 10 addresses." });
  });

  it("refuses an invalid address by its line number, never echoing it", async () => {
    await expect(setMadeFormReplyAlertEmails(director, "club-a", "form-1", "ok@example.test\nnot-an-address")).rejects.toMatchObject({ code: "VALIDATION_FAILED", message: expect.stringMatching(/^Address 2:/) });
    expect(mocks.formUpdate).not.toHaveBeenCalled();
  });

  it("audits the count only, never an address", async () => {
    await setMadeFormReplyAlertEmails(director, "club-a", "form-1", "leader@example.test");
    const audit = mocks.writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "CLUB_MADE_FORM_REPLY_ALERTS_CHANGED", entityId: "form-1", metadata: expect.objectContaining({ addressCount: 1 }) });
    expect(JSON.stringify(audit)).not.toContain("example.test");
  });

  it.each(outsiders)("refuses %s", async (_name, viewer) => {
    await expect(setMadeFormReplyAlertEmails(viewer, "club-a", "form-1", "leader@example.test")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getMadeFormReplyAlertEmails(viewer, "club-a", "form-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.formUpdate).not.toHaveBeenCalled();
  });

  it("treats another club's form as not found", async () => {
    mocks.formFindFirst.mockResolvedValue(null);
    await expect(setMadeFormReplyAlertEmails(director, "club-a", "form-of-club-b", "leader@example.test")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
  });
});

describe("the reply email (#2099)", () => {
  const link = {
    id: "link-1",
    status: "OPEN",
    expiresAt: new Date("2026-11-20T00:00:00Z"),
    organizationId: "club-a",
    formId: "form-1",
    rosterMemberId: "member-1",
    rosterMember: { status: "ACTIVE", person: { firstName: "Sam", lastName: "Sample" } },
    organization: { name: "Riverton Pathfinders", isActive: true, type: "CLUB" },
    form: { id: "form-1", organizationId: "club-a", name: "Camp-out sign-up", note: "", questions, status: "OPEN" },
  };
  const TOKEN = "T".repeat(43);

  beforeEach(() => {
    mocks.linkFindUnique.mockResolvedValue(link);
    mocks.linkUpdateMany.mockResolvedValue({ count: 1 });
    mocks.formFindFirst.mockResolvedValue({ name: "Camp-out sign-up", replyAlertEmails: ["leader@example.test", "deputy@example.test"] });
  });

  it("queues one email per address that names the form and the club and holds no answer, question, name or family email", async () => {
    await submitMadeFormViaLink(TOKEN, { q_1: "Yes", q_2: "Medium" }, now);
    expect(mocks.outboxCreate).toHaveBeenCalledTimes(2);
    const rows = mocks.outboxCreate.mock.calls.map(([call]) => call.data);
    expect(rows.map((row) => row.recipientEmail)).toEqual(["leader@example.test", "deputy@example.test"]);
    for (const row of rows) {
      expect(row.templateKey).toBe("CLUB_MADE_FORM_REPLY");
      const text = `${row.subjectSnapshot}\n${row.bodyTextSnapshot}\n${JSON.stringify(row.metadata)}`;
      expect(row.subjectSnapshot).toContain("Camp-out sign-up");
      expect(row.bodyTextSnapshot).toContain("Riverton Pathfinders");
      expect(row.bodyTextSnapshot).toContain("https://events.imsda.test/account/clubs/club-a/forms/made/form-1");
      for (const forbidden of ["Can you come", "Shirt size", "Medium", "Small", "Sam", "Sample", "Yes"]) expect(text, forbidden).not.toContain(forbidden);
    }
    expect(mocks.processQueue).toHaveBeenCalledWith({ messageIds: ["msg-1", "msg-1"] });
  });

  it("queues nothing when no address is listed", async () => {
    mocks.formFindFirst.mockResolvedValue({ name: "Camp-out sign-up", replyAlertEmails: [] });
    await submitMadeFormViaLink(TOKEN, { q_1: "Yes" }, now);
    expect(mocks.outboxCreate).not.toHaveBeenCalled();
  });

  it("never undoes the reply when queueing or delivering fails", async () => {
    mocks.outboxCreate.mockRejectedValue(new Error("outbox down"));
    await expect(submitMadeFormViaLink(TOKEN, { q_1: "Yes" }, now)).resolves.toMatchObject({ confirmationMessage: expect.any(String) });
    expect(mocks.replyCreate).toHaveBeenCalledTimes(1);
    mocks.outboxCreate.mockResolvedValue({ id: "msg-2" });
    mocks.processQueue.mockRejectedValue(new Error("mail down"));
    await expect(submitMadeFormViaLink(TOKEN, { q_1: "Yes" }, now)).resolves.toMatchObject({ confirmationMessage: expect.any(String) });
  });

  it("adds nothing twice for the same reply", async () => {
    mocks.outboxFindMany.mockImplementation(async ({ where }: { where: { idempotencyKey: { in: string[] } } }) => where.idempotencyKey.in.map((idempotencyKey) => ({ idempotencyKey })));
    await submitMadeFormViaLink(TOKEN, { q_1: "Yes" }, now);
    expect(mocks.outboxCreate).not.toHaveBeenCalled();
  });

  it("builds its text from the two names, the product and a link only", () => {
    const content = clubMadeFormReplyContent({ formName: "Camp-out {{club_made_form_link}}", clubName: "Riverton Pathfinders", productName: "Example Events", link: "https://events.imsda.test/account/clubs/club-a/forms/made/form-1" });
    expect(content.subject).toContain("Riverton Pathfinders");
    expect(content.subject).not.toContain("{{club_made_form_link}}");
    expect(content.bodyText).not.toContain("{{");
    expect(content.bodyText).toContain("The answers are not in this email.");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

/** Deleting a filled club form and a club-made form answer: who may, what is refused, what is audited. Synthetic data only. */
const mocks = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
  queryRaw: vi.fn(),
  submissionFindFirst: vi.fn(),
  submissionDelete: vi.fn(),
  linkDelete: vi.fn(),
  outboxUpdateMany: vi.fn(),
  madeLinkDelete: vi.fn(),
  replyFindFirst: vi.fn(),
  chargeFindFirst: vi.fn(),
  chargeUpdate: vi.fn(),
  attemptFindFirst: vi.fn(),
  reconcile: vi.fn(),
  requestUpdateMany: vi.fn(),
}));

const client = {
  $queryRaw: mocks.queryRaw,
  clubFormSubmission: { findFirst: mocks.submissionFindFirst, delete: mocks.submissionDelete },
  clubFormLink: { delete: mocks.linkDelete },
  clubMadeFormLink: { delete: mocks.madeLinkDelete },
  clubFormDeletionRequest: { updateMany: mocks.requestUpdateMany },
  clubMadeFormReply: { findFirst: mocks.replyFindFirst },
  clubCharge: { findFirst: mocks.chargeFindFirst, update: mocks.chargeUpdate },
  clubCardPaymentAttempt: { findFirst: mocks.attemptFindFirst },
  messageOutbox: { updateMany: mocks.outboxUpdateMany },
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-club-form-tests", APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/modules/legal-holds/answers-under-hold", () => ({ clubFormAnswersUnderHold: async () => false }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-payments/charge-reconcile", () => ({ reconcileStaleClubAttempts: mocks.reconcile }));
vi.mock("@/modules/communications/account-email", () => ({ isAccountEmailConfigured: () => true, getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@example.test", replyTo: null }) }));

import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { deleteClubFormSubmission } from "@/modules/club-forms/links";
import { deleteMadeFormReply } from "@/modules/club-made-forms/repository";

const director: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-1" } };
const otherDirector: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-b", actor: { kind: "ATTENDEE", accountId: "acct-9" } };
const staff: ClubFormsViewer = { kind: "STAFF", userId: "staff-1", systemAdmin: true, clubsAdministrator: false, sensitiveAnswers: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.writeAuditLog.mockResolvedValue({});
  mocks.queryRaw.mockResolvedValue([]);
  mocks.submissionFindFirst.mockResolvedValue({
    id: "sub-1", templateId: "t-1", linkId: "link-1", status: "SUBMITTED", enteredVia: "LINK", hasSensitiveAnswers: false, rosterAction: null,
    template: { key: "club_camp_form" }, link: { messageId: "message-1" },
  });
  mocks.replyFindFirst.mockResolvedValue({ id: "reply-1", linkId: "mlink-1", paidAt: null, feeCents: null });
  mocks.chargeFindFirst.mockResolvedValue(null);
  mocks.attemptFindFirst.mockResolvedValue(null);
});

describe("deleting a filled club form", () => {
  it("deletes the form and its link, and audits who and which form but not the answers or the name", async () => {
    await deleteClubFormSubmission(director, "club-a", "sub-1");
    expect(mocks.submissionFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "sub-1", organizationId: "club-a" } }));
    expect(mocks.submissionDelete).toHaveBeenCalledWith({ where: { id: "sub-1" } });
    expect(mocks.linkDelete).toHaveBeenCalledWith({ where: { id: "link-1" } });
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_FORM_SUBMISSION_DELETED", entityType: "ClubFormSubmission", entityId: "sub-1" });
    expect(audit.metadata).toMatchObject({ organizationId: "club-a", templateKey: "club_camp_form", hadSensitiveAnswers: false, hadLink: true });
    expect(JSON.stringify(audit)).not.toMatch(/answers"|subjectName|@/);
    expect(mocks.writeAuditLog.mock.calls[0]![1]).toBe(client);
  });

  it("deletes a form with no link without touching links", async () => {
    mocks.submissionFindFirst.mockResolvedValue({ id: "sub-2", templateId: "t-1", linkId: null, status: "DRAFT", enteredVia: "ATTENDEE", hasSensitiveAnswers: false, rosterAction: null, template: { key: "x" }, link: null });
    await deleteClubFormSubmission(director, "club-a", "sub-2");
    expect(mocks.submissionDelete).toHaveBeenCalled();
    expect(mocks.linkDelete).not.toHaveBeenCalled();
  });

  it("treats another club's form as not found", async () => {
    mocks.submissionFindFirst.mockResolvedValue(null);
    await expect(deleteClubFormSubmission(director, "club-a", "sub-of-b")).rejects.toMatchObject({ code: "SUBMISSION_NOT_FOUND" });
    expect(mocks.submissionDelete).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses open applications and TLT forms, which the conference keeps", async () => {
    mocks.submissionFindFirst.mockResolvedValue({ id: "sub-3", templateId: "t-1", linkId: null, status: "SUBMITTED", enteredVia: "OPEN_APPLICATION", hasSensitiveAnswers: false, rosterAction: null, template: { key: "club_tlt_application" }, link: null });
    await expect(deleteClubFormSubmission(director, "club-a", "sub-3")).rejects.toMatchObject({ code: "FORBIDDEN" });
    mocks.submissionFindFirst.mockResolvedValue({ id: "sub-4", templateId: "t-1", linkId: "link-4", status: "SUBMITTED", enteredVia: "LINK", hasSensitiveAnswers: false, rosterAction: null, template: { key: "tlt_program_recommendation" }, link: null });
    await expect(deleteClubFormSubmission(director, "club-a", "sub-4")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.submissionDelete).not.toHaveBeenCalled();
  });

  it("refuses a form with sensitive (health) answers and points to Request deletion", async () => {
    mocks.submissionFindFirst.mockResolvedValue({ id: "sub-5", templateId: "t-1", linkId: "link-5", status: "SUBMITTED", enteredVia: "LINK", hasSensitiveAnswers: true, rosterAction: null, template: { key: "annual_health_form" }, link: null });
    await expect(deleteClubFormSubmission(director, "club-a", "sub-5")).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("Request deletion") });
    expect(mocks.submissionDelete).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses staff acting as the director", async () => {
    const acting = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "STAFF_ACTING", userId: "staff-1", actAsId: "act-1" } } as unknown as ClubFormsViewer;
    await expect(deleteClubFormSubmission(acting, "club-a", "sub-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.submissionFindFirst).not.toHaveBeenCalled();
  });

  it("refuses anyone who is not a leader of this club", async () => {
    await expect(deleteClubFormSubmission(otherDirector, "club-a", "sub-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(deleteClubFormSubmission(staff, "club-a", "sub-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.submissionFindFirst).not.toHaveBeenCalled();
  });
});

describe("deleting a club-made form answer", () => {
  it("deletes the family's link with the answer and audits without answers", async () => {
    await deleteMadeFormReply(director, "club-a", "form-1", "reply-1");
    expect(mocks.madeLinkDelete).toHaveBeenCalledWith({ where: { id: "mlink-1" } });
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_MADE_FORM_REPLY_DELETED", entityId: "reply-1" });
    expect(audit.metadata).toMatchObject({ organizationId: "club-a", formId: "form-1", markedPaid: false });
  });

  it("cancels a card charge nobody has paid", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "OPEN" });
    await deleteMadeFormReply(director, "club-a", "form-1", "reply-1");
    expect(mocks.chargeUpdate).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "charge-1" }, data: expect.objectContaining({ status: "CANCELLED" }) }));
    expect(mocks.madeLinkDelete).toHaveBeenCalled();
  });

  it("refuses an answer paid by card, and deletes nothing", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "PAID" });
    await expect(deleteMadeFormReply(director, "club-a", "form-1", "reply-1")).rejects.toMatchObject({ code: "MADE_FORM_LOCKED" });
    expect(mocks.madeLinkDelete).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses while a card payment is being confirmed", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "OPEN" });
    mocks.attemptFindFirst.mockResolvedValue({ id: "attempt-1" });
    await expect(deleteMadeFormReply(director, "club-a", "form-1", "reply-1")).rejects.toMatchObject({ code: "MADE_FORM_LOCKED" });
    expect(mocks.chargeUpdate).not.toHaveBeenCalled();
    expect(mocks.madeLinkDelete).not.toHaveBeenCalled();
  });

  it("treats another club's or form's answer as not found", async () => {
    mocks.replyFindFirst.mockResolvedValue(null);
    await expect(deleteMadeFormReply(director, "club-a", "form-1", "reply-of-b")).rejects.toMatchObject({ code: "MADE_FORM_NOT_FOUND" });
    expect(mocks.madeLinkDelete).not.toHaveBeenCalled();
  });

  it("refuses staff and other clubs' leaders", async () => {
    await expect(deleteMadeFormReply(staff, "club-a", "form-1", "reply-1")).rejects.toBeTruthy();
    await expect(deleteMadeFormReply(otherDirector, "club-a", "form-1", "reply-1")).rejects.toBeTruthy();
    expect(mocks.replyFindFirst).not.toHaveBeenCalled();
  });
});

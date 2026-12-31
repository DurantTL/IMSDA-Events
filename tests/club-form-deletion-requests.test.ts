import { beforeEach, describe, expect, it, vi } from "vitest";

/** Asking to delete a filled club form that holds private answers, and a Clubs Administrator deciding. Synthetic data only. */
const mocks = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
  queryRaw: vi.fn(),
  submissionFindFirst: vi.fn(),
  submissionDelete: vi.fn(),
  linkDelete: vi.fn(),
  outboxUpdateMany: vi.fn(),
  requestFindFirst: vi.fn(),
  requestCreate: vi.fn(),
  requestUpdate: vi.fn(),
  requestUpdateMany: vi.fn(),
  outboxCreate: vi.fn(),
  grantFindMany: vi.fn(),
}));

const client = {
  $queryRaw: mocks.queryRaw,
  clubFormSubmission: { findFirst: mocks.submissionFindFirst, delete: mocks.submissionDelete },
  clubFormLink: { delete: mocks.linkDelete },
  messageOutbox: { updateMany: mocks.outboxUpdateMany, create: mocks.outboxCreate },
  platformSettings: { findUnique: async () => null },
  clubDirectorGrant: { findMany: mocks.grantFindMany },
  attendeeAccount: { findUnique: async () => ({ email: "director@example.test", displayName: "Sam Sample" }) },
  clubFormDeletionRequest: { findFirst: mocks.requestFindFirst, create: mocks.requestCreate, update: mocks.requestUpdate, updateMany: mocks.requestUpdateMany },
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-club-form-tests", APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/modules/legal-holds/answers-under-hold", () => ({ clubFormAnswersUnderHold: async () => false }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/communications/account-email", () => ({ isAccountEmailConfigured: () => false, getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@example.test", replyTo: null }) }));

import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { approveClubFormDeletion, cancelClubFormDeletionRequest, declineClubFormDeletion, requestClubFormDeletion } from "@/modules/club-forms/deletion-requests";
import { deleteClubFormSubmission } from "@/modules/club-forms/links";

const director: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-1" } };
const otherDirector: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-b", actor: { kind: "ATTENDEE", accountId: "acct-9" } };
const acting = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "STAFF_ACTING", userId: "staff-1", actAsId: "act-1" } } as unknown as ClubFormsViewer;
const admin = { id: "admin-1" };
const reason = "The family moved away and asked us to remove it.";

const health = { id: "sub-1", enteredVia: "LINK", hasSensitiveAnswers: true, template: { key: "annual_health_form" } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.writeAuditLog.mockResolvedValue({});
  mocks.queryRaw.mockResolvedValue([]);
  mocks.submissionFindFirst.mockResolvedValue(health);
  mocks.requestFindFirst.mockResolvedValue(null);
  mocks.requestCreate.mockResolvedValue({ id: "req-1" });
  mocks.outboxCreate.mockResolvedValue({ id: "message-1" });
  mocks.grantFindMany.mockResolvedValue([grant("director@example.test"), grant("deputy@example.test")]);
});

const grant = (email: string) => ({ role: "DIRECTOR", effectiveFrom: new Date("2026-01-01T00:00:00Z"), effectiveTo: null, revokedAt: null, attendeeAccount: { displayName: "Sam Sample", email } });

describe("a director asks to delete a form with private answers", () => {
  it("creates the request with the reason and audits without the reason", async () => {
    await expect(requestClubFormDeletion(director, "club-a", "sub-1", { reason })).resolves.toEqual({ id: "req-1" });
    expect(mocks.requestCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ organizationId: "club-a", submissionId: "sub-1", reason, requestedByAccountId: "acct-1" }) }));
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_FORM_DELETION_REQUESTED", entityId: "req-1" });
    expect(JSON.stringify(audit)).not.toContain("moved away");
  });

  it("refuses a reason that is too short or missing", async () => {
    await expect(requestClubFormDeletion(director, "club-a", "sub-1", { reason: "no" })).rejects.toThrow();
    await expect(requestClubFormDeletion(director, "club-a", "sub-1", {})).rejects.toThrow();
    expect(mocks.requestCreate).not.toHaveBeenCalled();
  });

  it("refuses a second open request for the same form", async () => {
    mocks.requestFindFirst.mockResolvedValue({ id: "req-0" });
    await expect(requestClubFormDeletion(director, "club-a", "sub-1", { reason })).rejects.toMatchObject({ code: "DELETION_REQUEST_EXISTS" });
    expect(mocks.requestCreate).not.toHaveBeenCalled();
  });

  it("refuses a form with no private answers (delete it directly), TLT forms and open applications", async () => {
    mocks.submissionFindFirst.mockResolvedValue({ ...health, hasSensitiveAnswers: false });
    await expect(requestClubFormDeletion(director, "club-a", "sub-1", { reason })).rejects.toMatchObject({ code: "FORBIDDEN" });
    mocks.submissionFindFirst.mockResolvedValue({ ...health, template: { key: "club_tlt_application" } });
    await expect(requestClubFormDeletion(director, "club-a", "sub-1", { reason })).rejects.toMatchObject({ code: "FORBIDDEN" });
    mocks.submissionFindFirst.mockResolvedValue({ ...health, enteredVia: "OPEN_APPLICATION" });
    await expect(requestClubFormDeletion(director, "club-a", "sub-1", { reason })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.requestCreate).not.toHaveBeenCalled();
  });

  it("treats another club's form as not found and refuses other leaders and staff acting as the director", async () => {
    mocks.submissionFindFirst.mockResolvedValue(null);
    await expect(requestClubFormDeletion(director, "club-a", "sub-b", { reason })).rejects.toMatchObject({ code: "SUBMISSION_NOT_FOUND" });
    await expect(requestClubFormDeletion(otherDirector, "club-a", "sub-1", { reason })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(requestClubFormDeletion(acting, "club-a", "sub-1", { reason })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("still refuses a direct delete of the same form", async () => {
    mocks.submissionFindFirst.mockResolvedValue({ ...health, templateId: "t-1", linkId: null, status: "SUBMITTED", rosterAction: null, link: null });
    await expect(deleteClubFormSubmission(director, "club-a", "sub-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.submissionDelete).not.toHaveBeenCalled();
  });
});

describe("cancelling a request", () => {
  it("cancels a waiting request of this club", async () => {
    mocks.requestFindFirst.mockResolvedValue({ id: "req-1", status: "REQUESTED", templateKey: "annual_health_form" });
    await cancelClubFormDeletionRequest(director, "club-a", "req-1");
    expect(mocks.requestUpdate).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "req-1" }, data: expect.objectContaining({ status: "CANCELLED" }) }));
    expect(mocks.requestFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "req-1", organizationId: "club-a" } }));
  });

  it("refuses one already decided, and another club's", async () => {
    mocks.requestFindFirst.mockResolvedValue({ id: "req-1", status: "APPROVED", templateKey: "x" });
    await expect(cancelClubFormDeletionRequest(director, "club-a", "req-1")).rejects.toMatchObject({ code: "DELETION_REQUEST_CLOSED" });
    mocks.requestFindFirst.mockResolvedValue(null);
    await expect(cancelClubFormDeletionRequest(director, "club-a", "req-of-b")).rejects.toMatchObject({ code: "DELETION_REQUEST_NOT_FOUND" });
    await expect(cancelClubFormDeletionRequest(otherDirector, "club-a", "req-1")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("the Clubs Administrator decides", () => {
  const waiting = { id: "req-1", status: "REQUESTED", requestedByAccountId: "acct-1", organizationId: "club-a", submissionId: "sub-1", templateKey: "annual_health_form" };
  const row = { id: "sub-1", templateId: "t-1", linkId: "link-1", status: "SUBMITTED", enteredVia: "LINK", hasSensitiveAnswers: true, rosterAction: null, link: { messageId: null } };

  it("approving deletes the form and its link and audits with the request id", async () => {
    mocks.requestFindFirst.mockResolvedValue(waiting);
    mocks.submissionFindFirst.mockResolvedValue(row);
    await approveClubFormDeletion(admin, "req-1", { note: "Approved." });
    expect(mocks.submissionDelete).toHaveBeenCalledWith({ where: { id: "sub-1" } });
    expect(mocks.linkDelete).toHaveBeenCalledWith({ where: { id: "link-1" } });
    expect(mocks.requestUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "APPROVED", decidedByUserId: "admin-1" }) }));
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_FORM_SUBMISSION_DELETED", actorUserId: "admin-1" });
    expect(audit.metadata).toMatchObject({ deletionRequestId: "req-1", hadSensitiveAnswers: true });
  });

  it("closes the request when the form is already gone", async () => {
    mocks.requestFindFirst.mockResolvedValue(waiting);
    mocks.submissionFindFirst.mockResolvedValue(null);
    await expect(approveClubFormDeletion(admin, "req-1", {})).resolves.toEqual({ deleted: false });
    expect(mocks.requestUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED" }) }));
    expect(mocks.submissionDelete).not.toHaveBeenCalled();
  });

  it("refuses a request that is already decided, and deletes nothing", async () => {
    mocks.requestFindFirst.mockResolvedValue({ ...waiting, status: "DECLINED" });
    await expect(approveClubFormDeletion(admin, "req-1", {})).rejects.toMatchObject({ code: "DELETION_REQUEST_CLOSED" });
    await expect(declineClubFormDeletion(admin, "req-1", { note: "Because." })).rejects.toMatchObject({ code: "DELETION_REQUEST_CLOSED" });
    expect(mocks.submissionDelete).not.toHaveBeenCalled();
  });

  it("declining needs a note, keeps the form and audits", async () => {
    mocks.requestFindFirst.mockResolvedValue(waiting);
    await expect(declineClubFormDeletion(admin, "req-1", { note: "" })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await declineClubFormDeletion(admin, "req-1", { note: "Keep it for the claim period.", emailReason: true });
    expect(mocks.requestUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "DECLINED", decisionNote: "Keep it for the claim period." }) }));
    expect(mocks.submissionDelete).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_FORM_DELETION_DECLINED" });
    expect(mocks.outboxCreate.mock.calls[0]![0].data).toMatchObject({ templateKey: "CLUB_FORM_DELETION_DECLINED", recipientEmail: "director@example.test" });
    expect(mocks.outboxCreate.mock.calls[0]![0].data.bodyTextSnapshot).toContain("Reason:\nKeep it for the claim period.");
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain("claim period");
    expect(mocks.outboxCreate).toHaveBeenCalledTimes(1);

    // Someone who no longer leads the club gets nothing; its current leaders do. An old page's note stays out.
    mocks.outboxCreate.mockClear();
    mocks.grantFindMany.mockResolvedValue([grant("new-director@example.test")]);
    await declineClubFormDeletion(admin, "req-1", { note: "Keep it for the claim period." });
    expect(mocks.outboxCreate.mock.calls.map((call) => call[0].data.recipientEmail)).toEqual(["new-director@example.test"]);
    expect(mocks.outboxCreate.mock.calls[0]![0].data.bodyTextSnapshot).not.toContain("claim period");
  });
});

import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => {
  const counter = () => ({ count: vi.fn(async () => 0) });
  return {
    registration: counter(),
    registrationForm: { findFirst: vi.fn(), delete: vi.fn() },
    registrationFormVersion: counter(),
    publicRegistrationSubmission: counter(),
    acknowledgmentEvidence: counter(),
    signatureEvidence: counter(),
    registrationCapacityReservation: counter(),
    staffRegistrationDraft: counter(),
    clubRegistrationDraft: counter(),
    clubParentSubmission: counter(),
    formUpload: counter(),
    programAssignmentRun: counter(),
    auditLog: { create: vi.fn() },
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
  };
});
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ ...db, $transaction: async (run: (tx: typeof db) => unknown) => run(db) }) }));

vi.mock("server-only", () => ({}));

const access = vi.hoisted(() => ({ requirePermission: vi.fn() }));
vi.mock("@/modules/access/authorization", async (actual) => ({ ...(await actual<object>()), requirePermission: access.requirePermission }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => undefined }));

import { DELETE, GET } from "@/app/api/events/[eventId]/forms/[formId]/deletion/route";
import { AccessDeniedError } from "@/modules/access/authorization";
import { deleteRegistrationForm, getRegistrationFormDeletionBlocker } from "@/modules/forms/form-deletion";

const form = (status: string, publishedAt: Date | null) => ({
  id: "form-1", name: "Extra form", slug: "extra-form", versions: [{ id: "v1", status, publishedAt }],
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const model of Object.values(db)) if (typeof model === "object" && "count" in model) model.count.mockResolvedValue(0);
  db.registrationForm.findFirst.mockResolvedValue(form("DRAFT", null));
});

describe("deleting a registration form", () => {
  it("deletes an unused form and records who did it", async () => {
    await deleteRegistrationForm("event-1", "form-1", "user-1");
    expect(db.registrationForm.delete).toHaveBeenCalledWith({ where: { id: "form-1" } });
    expect(db.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "REGISTRATION_FORM_DELETED", actorUserId: "user-1", entityId: "form-1" }) });
  });

  it("only finds a form inside its own event", async () => {
    db.registrationForm.findFirst.mockResolvedValue(null);
    await expect(deleteRegistrationForm("other-event", "form-1", "user-1")).rejects.toMatchObject({ code: "FORM_NOT_FOUND" });
    expect(db.registrationForm.delete).not.toHaveBeenCalled();
  });

  it("asks for a published form to be withdrawn first", async () => {
    db.registrationForm.findFirst.mockResolvedValue(form("PUBLISHED", new Date()));
    await expect(getRegistrationFormDeletionBlocker("event-1", "form-1")).resolves.toMatch(/Withdraw it first/);
  });

  it.each([
    ["publicRegistrationSubmission", /2 registrations/],
    ["staffRegistrationDraft", /started by staff/],
    ["acknowledgmentEvidence", /signed records/],
    ["clubParentSubmission", /parent sign-ups/],
    ["formUpload", /uploaded files/],
    ["registration", /2 registrations/],
    ["signatureEvidence", /signed records/],
    ["registrationCapacityReservation", /2 registrations/],
    ["programAssignmentRun", /assignment runs/],
  ] as const)("keeps a form that has %s rows", async (model, reason) => {
    db[model].count.mockResolvedValue(2);
    await expect(deleteRegistrationForm("event-1", "form-1", "user-1")).rejects.toMatchObject({ code: "FORM_IN_USE", message: expect.stringMatching(reason) });
    expect(db.registrationForm.delete).not.toHaveBeenCalled();
  });

  it("keeps a once-published form while club drafts have no other form to open in", async () => {
    db.registrationForm.findFirst.mockResolvedValue(form("ARCHIVED", new Date()));
    db.clubRegistrationDraft.count.mockResolvedValue(1);
    await expect(getRegistrationFormDeletionBlocker("event-1", "form-1")).resolves.toMatch(/1 saved club draft/);
    db.registrationFormVersion.count.mockResolvedValue(1);
    await expect(getRegistrationFormDeletionBlocker("event-1", "form-1")).resolves.toBeNull();
  });

  it("lets a never-published form go while the event has club drafts", async () => {
    db.clubRegistrationDraft.count.mockResolvedValue(3);
    await expect(getRegistrationFormDeletionBlocker("event-1", "form-1")).resolves.toBeNull();
  });
});

describe("the delete route", () => {
  const context = { params: Promise.resolve({ eventId: "event-1", formId: "form-1" }) };
  const request = (method: string, origin = "http://localhost") =>
    new Request("http://localhost/api/events/event-1/forms/form-1/deletion", { method, headers: { origin } });

  beforeEach(() => { access.requirePermission.mockResolvedValue({ user: { id: "user-1" } }); });

  it("refuses someone without MANAGE_FORMS", async () => {
    access.requirePermission.mockRejectedValue(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    expect((await GET(request("GET"), context)).status).toBe(403);
    expect((await DELETE(request("DELETE"), context)).status).toBe(403);
    expect(db.registrationForm.delete).not.toHaveBeenCalled();
    expect(access.requirePermission).toHaveBeenCalledWith(undefined, "event-1", "MANAGE_FORMS", expect.any(Function));
  });

  it("refuses a cross-origin delete", async () => {
    expect((await DELETE(request("DELETE", "https://elsewhere.example"), context)).status).toBe(403);
    expect(db.registrationForm.delete).not.toHaveBeenCalled();
  });

  it("answers 409 with the plain reason, and 404 for another event's form", async () => {
    db.publicRegistrationSubmission.count.mockResolvedValue(1);
    const held = await DELETE(request("DELETE"), context);
    expect(held.status).toBe(409);
    await expect(held.json()).resolves.toMatchObject({ message: expect.stringMatching(/1 registration/) });
    db.registrationForm.findFirst.mockResolvedValue(null);
    expect((await DELETE(request("DELETE"), context)).status).toBe(404);
  });

  it("says plainly when the database refuses because the form was just used", async () => {
    db.registrationForm.delete.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("fk", { code: "P2003", clientVersion: "test" }));
    await expect(deleteRegistrationForm("event-1", "form-1", "user-1")).rejects.toMatchObject({ code: "FORM_IN_USE" });
  });
});

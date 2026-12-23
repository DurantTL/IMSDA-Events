import { beforeEach, describe, expect, it, vi } from "vitest";

/** What stays available on an archived event because it only takes something back, takes something down or reads (#159). */
const db = vi.hoisted(() => ({
  event: { findUnique: vi.fn(), findFirst: vi.fn() },
  eventModule: { findUnique: vi.fn() },
  registration: { findMany: vi.fn() },
  eventPhotoConsent: { findMany: vi.fn(), create: vi.fn() },
  eventPhoto: { updateMany: vi.fn() },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
}));
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  requirePermission: vi.fn(),
  approveEventPhoto: vi.fn(),
  rejectEventPhoto: vi.fn(),
  removeEventPhoto: vi.fn(),
  dismissEventPhotoTakedown: vi.fn(),
  withdrawAcknowledgmentEvidence: vi.fn(),
  voidAcknowledgmentEvidence: vi.fn(),
  formUploadActor: vi.fn(),
  issueFormUploadAccess: vi.fn(),
  writeAuditLog: vi.fn(),
  matchingRegistrationIds: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.unmock("@/modules/events/archived-read-only");
vi.unmock("@/modules/events/archived-read-only-guard");
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/access/authorization", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/access/authorization")>()),
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/modules/event-photos/repository", () => ({
  approveEventPhoto: mocks.approveEventPhoto,
  rejectEventPhoto: mocks.rejectEventPhoto,
  removeEventPhoto: mocks.removeEventPhoto,
  dismissEventPhotoTakedown: mocks.dismissEventPhotoTakedown,
}));
vi.mock("@/modules/acknowledgments/repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/acknowledgments/repository")>()),
  withdrawAcknowledgmentEvidence: mocks.withdrawAcknowledgmentEvidence,
  voidAcknowledgmentEvidence: mocks.voidAcknowledgmentEvidence,
}));
vi.mock("@/modules/form-uploads/repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/form-uploads/repository")>()),
  issueFormUploadAccess: mocks.issueFormUploadAccess,
}));
vi.mock("@/modules/form-uploads/route-support", () => ({
  formUploadActor: mocks.formUploadActor,
  formUploadApiError: (error: unknown) => { throw error; },
}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({
  matchingRegistrationIdsForVerifiedEmail: mocks.matchingRegistrationIds,
}));
vi.mock("@/modules/event-photos/age", () => ({
  accountIsKnownMinor: vi.fn(async () => false),
  contactIsKnownMinor: vi.fn(async () => false),
  attendeeChildStatus: vi.fn(() => "CHILD"),
}));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: vi.fn(async () => ({ generalHelpEmail: "help@example.test" })) }));

import { POST as withdrawPost } from "@/app/api/events/[eventId]/registrations/[registrationId]/acknowledgments/[evidenceId]/withdraw/route";
import { POST as voidPost } from "@/app/api/events/[eventId]/registrations/[registrationId]/acknowledgments/[evidenceId]/void/route";
import { POST as uploadAccessPost } from "@/app/api/events/[eventId]/form-uploads/[uploadId]/access/route";
import { PATCH as photosPatch } from "@/app/api/events/[eventId]/photos/route";
import { attendeePhotoEvent } from "@/modules/event-photos/access";
import { answerPhotoPermission, getPhotoPermissionView } from "@/modules/event-photos/consent";
import { archivedWriteTarget } from "@/modules/events/archived-read-only";

const origin = "https://events.imsda.test";
const archivedAt = new Date("2026-10-01T00:00:00Z");

const send = (path: string, method: string, body: unknown) => new Request(`${origin}${path}`, {
  method,
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks();
  db.event.findUnique.mockResolvedValue({ archivedAt, isBillingContainer: false });
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "u1", globalRole: "STAFF" } });
  mocks.findActiveMembership.mockResolvedValue({ status: "ACTIVE", role: "EVENT_ADMIN", permissions: [] });
  mocks.requirePermission.mockResolvedValue({ user: { id: "u1" } });
});

describe("which writes stay open on an archived event (#159)", () => {
  it.each([
    ["PATCH", "/api/events/e1/photos"],
    ["POST", "/api/events/e1/registrations/r1/acknowledgments/a1/withdraw"],
    ["POST", "/api/events/e1/form-uploads/f1/access"],
    ["PUT", "/api/public/manage/t0k3n/photo-permission"],
  ])("lets %s %s through", (method, path) => {
    expect(archivedWriteTarget(method, path)).toBeNull();
  });

  it.each([
    ["POST", "/api/events/e1/photos"],
    ["DELETE", "/api/events/e1/photos"],
    ["POST", "/api/events/e1/registrations/r1/acknowledgments"],
    ["POST", "/api/events/e1/registrations/r1/acknowledgments/a1/void"],
    ["DELETE", "/api/events/e1/registrations/r1/acknowledgments/a1/withdraw"],
    ["POST", "/api/events/e1/form-uploads"],
    ["DELETE", "/api/events/e1/form-uploads/f1"],
    ["POST", "/api/events/e1/form-uploads/f1/hold"],
    ["POST", "/api/public/manage/t0k3n/photo-permission"],
    ["PUT", "/api/public/manage/t0k3n/photo-permission/other"],
    ["PATCH", "/api/public/manage/t0k3n"],
  ])("still checks %s %s", (method, path) => {
    expect(archivedWriteTarget(method, path)).not.toBeNull();
  });
});

describe("staff photo actions on an archived event (#159)", () => {
  const act = (body: unknown) => photosPatch(send("/api/events/e1/photos", "PATCH", body), { params: Promise.resolve({ eventId: "e1" }) });

  it("removes and rejects", async () => {
    expect((await act({ action: "REMOVE", photoId: "p1" })).status).toBe(200);
    expect((await act({ action: "REJECT", photoId: "p2" })).status).toBe(200);
    expect(mocks.removeEventPhoto).toHaveBeenCalledWith("e1", "u1", "p1");
    expect(mocks.rejectEventPhoto).toHaveBeenCalledWith("e1", "u1", "p2");
  });

  it.each([
    { action: "APPROVE", photoId: "p1", childrenConfirmed: true, withdrawalsSeen: 0 },
    { action: "DISMISS_TAKEDOWN", takedownId: "t1" },
  ])("refuses $action after the permission check", async (body) => {
    const response = await act(body);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("EVENT_ARCHIVED");
    expect(mocks.requirePermission).toHaveBeenCalled();
    expect(mocks.approveEventPhoto).not.toHaveBeenCalled();
    expect(mocks.dismissEventPhotoTakedown).not.toHaveBeenCalled();
  });
});

describe("acknowledgments and uploaded files on an archived event (#159)", () => {
  const acknowledgment = { params: Promise.resolve({ eventId: "e1", registrationId: "r1", evidenceId: "a1" }) };

  it("records a withdrawal", async () => {
    mocks.withdrawAcknowledgmentEvidence.mockResolvedValue({ withdrawal: {}, created: true, replayed: false });
    const response = await withdrawPost(
      send("/api/events/e1/registrations/r1/acknowledgments/a1/withdraw", "POST", { channel: "PAPER", paperLocation: "Sample binder", clientRequestId: "0b8f3c1e-4a2d-4c55-9d3e-2f7a1b6c9e10" }),
      acknowledgment,
    );
    expect([200, 201]).toContain(response.status);
    expect(mocks.withdrawAcknowledgmentEvidence).toHaveBeenCalled();
  });

  it("still refuses voiding", async () => {
    const response = await voidPost(send("/api/events/e1/registrations/r1/acknowledgments/a1/void", "POST", {}), acknowledgment);
    expect(response.status).toBe(409);
    expect(mocks.voidAcknowledgmentEvidence).not.toHaveBeenCalled();
  });

  it("opens an uploaded file", async () => {
    mocks.issueFormUploadAccess.mockResolvedValue({ token: "t", expiresAt: new Date("2026-12-23T00:00:00Z") });
    const response = await uploadAccessPost(send("/api/events/e1/form-uploads/f1/access", "POST", {}), { params: Promise.resolve({ eventId: "e1", uploadId: "f1" }) });
    expect(response.status).toBe(200);
  });
});

describe("a parent's photo answer on an archived event (#159)", () => {
  const event = {
    id: "e1", startsAt: new Date("2026-06-01T15:00:00Z"), timezone: "America/Chicago", helpEmail: null,
    attendeeEditPolicy: "PRIVATE_LINK", archivedAt, isBillingContainer: false,
  };
  const attendee = (id: string, firstName: string) => ({
    id, personId: `person-${id}`, profileSnapshot: {}, formResponses: {}, attendeeTypeDefinition: null,
    person: { firstName, lastName: "Sample", normalizedEmail: null, anonymizedAt: null },
  });
  const answer = (attendeeId: string, granted: boolean) => ({
    id: `answer-${attendeeId}`, attendeeId, registrationId: "r1", personId: `person-${attendeeId}`, granted,
  });
  const save = (answers: Record<string, { granted: boolean; previousAnswerId: string | null }>) =>
    answerPhotoPermission({ eventId: "e1", registrationIds: ["r1"], wordingVersion: 1, answers, actor: { privateLink: true } });

  beforeEach(() => {
    db.eventModule.findUnique.mockResolvedValue({ id: "m1" });
    db.$queryRaw.mockResolvedValue([]);
    db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
    db.registration.findMany.mockResolvedValue([{
      id: "r1", accountHolderPersonId: "parent", contactSnapshot: {},
      accountHolderPerson: { firstName: "Parent", lastName: "Sample", normalizedEmail: "parent@example.test" },
      event, attendees: [attendee("c1", "Avery"), attendee("c2", "Blake")],
    }]);
    db.eventPhotoConsent.findMany.mockResolvedValue([answer("c1", true), answer("c2", false)]);
    db.eventPhotoConsent.create.mockResolvedValue({ id: "new" });
    db.eventPhoto.updateMany.mockResolvedValue({ count: 1 });
  });

  it("takes a Yes back and hides the affected photos", async () => {
    await save({ c1: { granted: false, previousAnswerId: "answer-c1" } });
    expect(db.eventPhotoConsent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ attendeeId: "c1", granted: false }) });
    expect(db.eventPhoto.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { recheckRequiredAt: expect.any(Date) } }));
  });

  it("refuses a new Yes", async () => {
    await expect(save({ c2: { granted: true, previousAnswerId: "answer-c2" } })).rejects.toMatchObject({ code: "EVENT_ARCHIVED", status: 409 });
    expect(db.eventPhotoConsent.create).not.toHaveBeenCalled();
  });

  it("tells the page only a Yes can be taken back", async () => {
    expect((await getPhotoPermissionView("e1", ["r1"])).withdrawOnly).toBe(true);
  });

  it("finds an archived event for the signed-in parent question only", async () => {
    db.event.findFirst.mockResolvedValue({ id: "e1", slug: "sample", name: "Sample", helpEmail: null });
    mocks.matchingRegistrationIds.mockResolvedValue([]);
    const account = { id: "a1", verifiedEmail: "parent@example.test", displayName: "Parent" };
    await attendeePhotoEvent(account, { id: "e1" });
    expect(db.event.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: "e1", isPublished: true, archivedAt: null } }));
    await attendeePhotoEvent(account, { id: "e1" }, { includeArchived: true });
    expect(db.event.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: "e1", isPublished: true } }));
  });
});

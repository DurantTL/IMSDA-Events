import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  orgFindUnique: vi.fn(),
  orgFindMany: vi.fn(),
  orgDeleteMany: vi.fn(),
  rosterDeleteMany: vi.fn(),
  grantDeleteMany: vi.fn(),
  writeAuditLog: vi.fn(),
  requireSystemAdministrator: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  photoKeys: vi.fn(),
  deletePhotoFiles: vi.fn(),
  documentKeys: vi.fn(),
  deleteDocumentFiles: vi.fn(),
}));

const client = {
  // No legal holds unless a test places one.
  $executeRaw: vi.fn(),
  healthSnapshotHold: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  organization: { findUnique: mocks.orgFindUnique, findMany: mocks.orgFindMany, deleteMany: mocks.orgDeleteMany },
  clubRosterMember: { deleteMany: mocks.rosterDeleteMany },
  clubDirectorGrant: { deleteMany: mocks.grantDeleteMany },
  clubHonorArchiveEntry: { count: vi.fn(async () => 0) },
  $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/profile-photos/member-photos", () => ({ rosterPhotoFileKeys: mocks.photoKeys, deleteMemberPhotoFilesQuietly: mocks.deletePhotoFiles }));
vi.mock("@/modules/club-documents/files", () => ({ clubDocumentFileKeys: mocks.documentKeys, deleteClubDocumentFilesQuietly: mocks.deleteDocumentFiles }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/organizations/access", () => ({ requireSystemAdministrator: mocks.requireSystemAdministrator }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));

import { DELETE } from "@/app/api/admin/organizations/[organizationId]/route";
import { AccessDeniedError } from "@/modules/access/authorization";
import { deleteOrganization, getOrganizationDeletionCheck } from "@/modules/organizations/repository";

function counts(overrides: Record<string, number> = {}) {
  return {
    childOrganizations: 0,
    eventRegistrations: 0,
    honorEnrollments: 0,
    rosterMembers: 12,
    directorGrants: 2,
    clubInvites: 1,
    monthlyReports: 3,
    externalIdentities: 0,
    sponsoredPromoCodes: 0,
    clubFormSubmissions: 0,
    clubFormLinks: 0,
    billingContacts: 0,
    contacts: 0,
    billingResponsibilities: 0,
    clubDocuments: 0,
    ...overrides,
  };
}

function club(overrides: Record<string, number> = {}) {
  return { id: "club-1", type: "CLUB", name: "Test Pathfinders", _count: counts(overrides) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.orgFindUnique.mockResolvedValue(club());
  mocks.orgFindMany.mockResolvedValue([]);
  mocks.photoKeys.mockResolvedValue([]);
  mocks.documentKeys.mockResolvedValue([]);
  mocks.orgDeleteMany.mockResolvedValue({ count: 1 });
  mocks.requireSystemAdministrator.mockResolvedValue({ id: "admin-1" });
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
});

describe("deleting Clubs and churches (#386)", () => {
  it("blocks deleting a club with records for a held event, and says to deactivate", async () => {
    client.healthSnapshotHold.findMany.mockResolvedValue([{ scope: "EVENT", personId: null, eventId: "event-1" }]);
    Object.assign(client.clubRosterMember, { findMany: vi.fn(async () => []) });
    Object.assign(client, { clubParentSubmission: { findMany: vi.fn(async () => []) }, clubParentInvitation: { count: vi.fn(async () => 1) } });

    expect((await getOrganizationDeletionCheck("club-1")).blockers).toEqual(["Records in this club are under a retention hold. Deactivate the club instead."]);
    await expect(deleteOrganization("club-1", "Test Pathfinders", "admin-1")).rejects.toMatchObject({ code: "ORGANIZATION_DELETE_BLOCKED" });
    expect(mocks.rosterDeleteMany).not.toHaveBeenCalled();
    client.healthSnapshotHold.findMany.mockResolvedValue([]);
  });

  it("blocks deleting an organization with billing contacts or billing responsibility (#165) and says to deactivate", async () => {
    mocks.orgFindUnique.mockResolvedValue({ id: "church-1", type: "CHURCH", name: "Test Church", _count: counts({ billingContacts: 1, billingResponsibilities: 3 }) });
    const check = await getOrganizationDeletionCheck("church-1");
    expect(check.blockers.join(" ")).toMatch(/1 billing contact.*3 registrations.*deactivate/);
    await expect(deleteOrganization("church-1", "Test Church", "admin-1")).rejects.toMatchObject({ code: "ORGANIZATION_DELETE_BLOCKED" });
    expect(mocks.orgDeleteMany).not.toHaveBeenCalled();
  });

  it("blocks deleting a church that has any pastor contact record, with a friendly message (#977)", async () => {
    mocks.orgFindUnique.mockResolvedValue({ id: "church-1", type: "CHURCH", name: "Test Church", _count: counts({ contacts: 2 }) });
    const check = await getOrganizationDeletionCheck("church-1");
    expect(check.blockers.join(" ")).toContain("This church has 2 pastor contact records, which are kept. Deactivate it instead.");
    await expect(deleteOrganization("church-1", "Test Church", "admin-1")).rejects.toMatchObject({ code: "ORGANIZATION_DELETE_BLOCKED" });
    expect(mocks.orgDeleteMany).not.toHaveBeenCalled();
  });

  it("reports what a club deletion removes", async () => {
    const check = await getOrganizationDeletionCheck("club-1");
    expect(check.blockers).toEqual([]);
    expect(check.removes).toEqual({ rosterMembers: 12, clubRoles: 2, invites: 1, monthlyReports: 3, providerIdentifiers: 0, documents: 0 });
  });

  it("counts the past-member archive honors a club deletion removes, without reading names", async () => {
    client.clubHonorArchiveEntry.count.mockResolvedValueOnce(3);
    expect((await getOrganizationDeletionCheck("club-1")).removes.pastMemberHonors).toBe(3);
  });

  it("counts a club's uploaded documents in what a deletion removes (#1708)", async () => {
    mocks.orgFindUnique.mockResolvedValue(club({ clubDocuments: 4 }));
    expect((await getOrganizationDeletionCheck("club-1")).removes.documents).toBe(4);
  });

  it("deletes the stored club document files after the club is deleted, and not when blocked (#1708)", async () => {
    mocks.documentKeys.mockResolvedValue(["club-documents/club-1/a.pdf", "club-documents/club-1/b.png"]);
    await deleteOrganization("club-1", "Test Pathfinders", "admin-1");
    expect(mocks.deleteDocumentFiles).toHaveBeenCalledWith(["club-documents/club-1/a.pdf", "club-documents/club-1/b.png"]);
    mocks.deleteDocumentFiles.mockClear();
    mocks.orgFindUnique.mockResolvedValueOnce(club({ eventRegistrations: 1 }));
    await expect(deleteOrganization("club-1", "Test Pathfinders", "admin-1")).rejects.toMatchObject({ code: "ORGANIZATION_DELETE_BLOCKED" });
    expect(mocks.deleteDocumentFiles).not.toHaveBeenCalled();
  });

  it("deletes the stored photo files of director-added photos after the club is deleted (#1640), and not when blocked", async () => {
    mocks.photoKeys.mockResolvedValue(["profile-photos/a.webp", "profile-photos/b.webp"]);
    await deleteOrganization("club-1", "Test Pathfinders", "admin-1");
    expect(mocks.deletePhotoFiles).toHaveBeenCalledWith(["profile-photos/a.webp", "profile-photos/b.webp"]);
    mocks.deletePhotoFiles.mockClear();
    mocks.orgFindUnique.mockResolvedValueOnce(club({ eventRegistrations: 1 }));
    await expect(deleteOrganization("club-1", "Test Pathfinders", "admin-1")).rejects.toMatchObject({ code: "ORGANIZATION_DELETE_BLOCKED" });
    expect(mocks.deletePhotoFiles).not.toHaveBeenCalled();
  });

  it("keeps a church that still has clubs, and a club with event registrations or honor enrollments", async () => {
    mocks.orgFindUnique.mockResolvedValueOnce({ id: "church-1", type: "CHURCH", name: "Test Church", _count: counts({ childOrganizations: 2 }) });
    expect((await getOrganizationDeletionCheck("church-1")).blockers[0]).toMatch(/2 clubs are listed under this church/);
    mocks.orgFindUnique.mockResolvedValueOnce(club({ eventRegistrations: 1, honorEnrollments: 4 }));
    const check = await getOrganizationDeletionCheck("club-1");
    expect(check.blockers).toHaveLength(2);
    expect(check.blockers[0]).toMatch(/deactivate the club instead/);

    mocks.orgFindUnique.mockResolvedValueOnce(club({ eventRegistrations: 1 }));
    await expect(deleteOrganization("club-1", "Test Pathfinders", "admin-1")).rejects.toMatchObject({ code: "ORGANIZATION_DELETE_BLOCKED" });
    expect(mocks.orgDeleteMany).not.toHaveBeenCalled();
  });

  it("keeps a church that sponsors promo codes, with a readable message instead of a database error (#545)", async () => {
    mocks.orgFindUnique.mockResolvedValueOnce({ id: "church-1", type: "CHURCH", name: "Test Church", _count: counts({ sponsoredPromoCodes: 2 }) });
    const check = await getOrganizationDeletionCheck("church-1");
    expect(check.blockers).toHaveLength(1);
    expect(check.blockers[0]).toMatch(/sponsors 2 promo codes/);
    expect(check.blockers[0]).toMatch(/Deactivate the church instead/);

    mocks.orgFindUnique.mockResolvedValueOnce({ id: "church-1", type: "CHURCH", name: "Test Church", _count: counts({ sponsoredPromoCodes: 1 }) });
    await expect(deleteOrganization("church-1", "Test Church", "admin-1")).rejects.toMatchObject({ code: "ORGANIZATION_DELETE_BLOCKED" });
    expect(mocks.orgDeleteMany).not.toHaveBeenCalled();
  });

  it("keeps a club with filled club forms or private links, and says why (#610)", async () => {
    mocks.orgFindUnique.mockResolvedValueOnce(club({ clubFormSubmissions: 3, clubFormLinks: 1 }));
    const check = await getOrganizationDeletionCheck("club-1");
    expect(check.blockers).toHaveLength(1);
    expect(check.blockers[0]).toMatch(/3 filled club forms and 1 private link/);
    expect(check.blockers[0]).toMatch(/Deactivate the club instead/);

    mocks.orgFindUnique.mockResolvedValueOnce(club({ clubFormLinks: 2 }));
    expect((await getOrganizationDeletionCheck("club-1")).blockers[0]).toMatch(/0 filled club forms and 2 private links/);

    mocks.orgFindUnique.mockResolvedValueOnce(club({ clubFormSubmissions: 1 }));
    await expect(deleteOrganization("club-1", "Test Pathfinders", "admin-1")).rejects.toMatchObject({ code: "ORGANIZATION_DELETE_BLOCKED" });
    expect(mocks.orgDeleteMany).not.toHaveBeenCalled();
  });

  it("needs the name typed exactly", async () => {
    await expect(deleteOrganization("club-1", "Test", "admin-1")).rejects.toMatchObject({ code: "ORGANIZATION_DELETE_NAME_MISMATCH" });
    expect(mocks.rosterDeleteMany).not.toHaveBeenCalled();
  });

  it("deletes the roster and club roles with the club, and audits counts only", async () => {
    await deleteOrganization("club-1", "  Test Pathfinders ", "admin-1");
    expect(mocks.rosterDeleteMany).toHaveBeenCalledWith({ where: { organizationId: "club-1" } });
    expect(mocks.grantDeleteMany).toHaveBeenCalledWith({ where: { organizationId: "club-1" } });
    expect(mocks.orgDeleteMany).toHaveBeenCalledWith({ where: { id: "club-1" } });
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "ORGANIZATION_DELETED", actorUserId: "admin-1", entityId: "club-1" });
    expect(JSON.stringify(audit)).not.toContain("Test Pathfinders");
  });

  it("the route requires a system administrator and maps a wrong name to 400", async () => {
    const request = () => new Request("http://localhost/api/admin/organizations/club-1", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmName: "Wrong" }),
    });
    const context = { params: Promise.resolve({ organizationId: "club-1" }) };
    expect((await DELETE(request(), context)).status).toBe(400);

    mocks.requireSystemAdministrator.mockRejectedValueOnce(new AccessDeniedError("No", 403, "PERMISSION_DENIED"));
    expect((await DELETE(request(), context)).status).toBe(403);
    expect(mocks.orgDeleteMany).not.toHaveBeenCalled();
  });
});

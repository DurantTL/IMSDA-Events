import { beforeEach, describe, expect, it, vi } from "vitest";

/** Club documents (#1708) against a mocked database and storage: the switch, the file checks, the limits, the audit and the cleanup. Synthetic data only. */

const mocks = vi.hoisted(() => {
  const prisma = {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    clubDocument: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), deleteMany: vi.fn(), aggregate: vi.fn() },
  };
  return { prisma, writeAuditLog: vi.fn(), writeStoredFile: vi.fn(), deleteAsset: vi.fn(), eventAssetResponse: vi.fn(), scan: vi.fn(), isClubFeatureEnabled: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.isClubFeatureEnabled }));
vi.mock("@/modules/events/asset-response", () => ({ eventAssetResponse: mocks.eventAssetResponse }));
vi.mock("@/modules/form-uploads/scan", () => ({ formUploadScanner: { scan: mocks.scan } }));
vi.mock("@/modules/events/asset-storage", async () => {
  const actual = await vi.importActual<typeof import("@/modules/events/asset-storage")>("@/modules/events/asset-storage");
  return { ...actual, writeStoredFile: mocks.writeStoredFile, deleteAsset: mocks.deleteAsset };
});

import {
  ClubDocumentError,
  addClubDocument,
  clubDocumentResponse,
  clubDocumentsAvailable,
  clubDocumentsStatus,
  deleteClubDocument,
  loadClubDocuments,
} from "@/modules/club-documents/repository";
import { CLUB_DOCUMENTS_PER_CLUB_MAX, CLUB_DOCUMENTS_TOTAL_MAX_BYTES, CLUB_DOCUMENT_MAX_BYTES } from "@/modules/club-documents/domain";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

const actor = { accountId: "account-1" };
const director = clubCapabilities("DIRECTOR");
const registrar = clubCapabilities("REGISTRAR");
const p = mocks.prisma;
const pdf = (extra = 0) => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, ...new Array(extra).fill(0x20)]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const row = { id: "doc-1", displayName: "Club budget.pdf", contentType: "application/pdf", byteSize: 8, createdAt: new Date("2026-11-10T18:00:00.000Z") };

beforeEach(() => {
  vi.clearAllMocks();
  p.$transaction.mockImplementation(async (work: (tx: typeof p) => unknown) => work(p));
  p.$executeRaw.mockResolvedValue(1);
  p.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  p.clubDocument.aggregate.mockResolvedValue({ _count: { _all: 0 }, _sum: { byteSize: null } });
  p.clubDocument.create.mockResolvedValue(row);
  p.clubDocument.deleteMany.mockResolvedValue({ count: 1 });
  mocks.isClubFeatureEnabled.mockResolvedValue(true);
  mocks.scan.mockResolvedValue("NOT_SCANNED");
  mocks.writeStoredFile.mockResolvedValue({ storageKey: "club-documents/club-1/generated.pdf", byteSize: 8, checksum: "abc" });
  mocks.deleteAsset.mockResolvedValue(undefined);
});

describe("who and when", () => {
  it("is available only to the director and deputy, and only with the feature on", async () => {
    expect(await clubDocumentsAvailable("club-1", director)).toBe(true);
    expect(await clubDocumentsAvailable("club-1", clubCapabilities("DEPUTY"))).toBe(true);
    expect(await clubDocumentsAvailable("club-1", registrar)).toBe(false);
    expect(await clubDocumentsAvailable("club-1", clubCapabilities("REPORTER"))).toBe(false);
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    expect(await clubDocumentsAvailable("club-1", director)).toBe(false);
    expect(mocks.isClubFeatureEnabled).toHaveBeenCalledWith("club-1", "club-documents");
  });

  it("loads nothing for a registrar or a club with the feature off, and this club's files, newest first, for a director", async () => {
    p.clubDocument.findMany.mockResolvedValue([row, { ...row, id: "doc-2", byteSize: 10 }]);
    expect(await loadClubDocuments("club-1", registrar)).toBeNull();
    mocks.isClubFeatureEnabled.mockResolvedValueOnce(false);
    expect(await loadClubDocuments("club-1", director)).toBeNull();
    expect(p.clubDocument.findMany).not.toHaveBeenCalled();
    expect(await loadClubDocuments("club-1", director)).toEqual({ documents: [row, { ...row, id: "doc-2", byteSize: 10 }], usedBytes: 18 });
    expect(p.clubDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "club-1" }, orderBy: [{ createdAt: "desc" }, { id: "asc" }] }));
  });

  it("counts files and bytes for the tools tile", async () => {
    p.clubDocument.aggregate.mockResolvedValue({ _count: { _all: 3 }, _sum: { byteSize: 5000 } });
    expect(await clubDocumentsStatus("club-1")).toEqual({ files: 3, usedBytes: 5000 });
    expect(p.clubDocument.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "club-1" } }));
  });
});

describe("uploading", () => {
  it("stores a PDF under the club's own folder, saves the row and audits ids, type and size only", async () => {
    const result = await addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "../Club budget.pdf" }, director, actor);
    expect(result).toEqual(row);
    expect(mocks.writeStoredFile).toHaveBeenCalledWith("club-documents/club-1", "pdf", expect.any(Uint8Array));
    const data = p.clubDocument.create.mock.calls[0]![0].data;
    expect(data).toEqual(expect.objectContaining({ organizationId: "club-1", contentType: "application/pdf", byteSize: 8, storageKey: "club-documents/club-1/generated.pdf", uploadedByAccountId: "account-1" }));
    expect(data.displayName).not.toContain("/");
    expect(data.displayName).not.toMatch(/^\./);
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toEqual(expect.objectContaining({ action: "CLUB_DOCUMENT_ADDED", entityType: "ClubDocument", entityId: "doc-1" }));
    expect(audit.metadata).toEqual(expect.objectContaining({ organizationId: "club-1", contentType: "application/pdf", byteSize: 8, actorAttendeeAccountId: "account-1" }));
    expect(JSON.stringify(audit)).not.toMatch(/budget|storageKey|generated/);
  });

  it("attributes an upload by staff acting as director to the user and act-as", async () => {
    await addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, director, { userId: "staff-1", actAsId: "act-1", viaClubsAdministrator: true });
    expect(p.clubDocument.create.mock.calls[0]![0].data).toEqual(expect.objectContaining({ uploadedByUserId: "staff-1" }));
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toEqual(expect.objectContaining({ actorUserId: "staff-1", metadata: expect.objectContaining({ actAsId: "act-1", actorRole: "CLUBS_ADMINISTRATOR" }) }));
  });

  it("refuses a registrar, and a club with the feature off, before anything is checked or written", async () => {
    await expect(addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, registrar, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    await expect(addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, director, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(mocks.writeStoredFile).not.toHaveBeenCalled();
    expect(p.clubDocument.create).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty file", new Uint8Array(0), "application/pdf", "FILE_EMPTY"],
    ["a file over the per-file limit", pdf(CLUB_DOCUMENT_MAX_BYTES), "application/pdf", "FILE_TOO_LARGE"],
    ["an SVG, whatever it claims", svg, "image/svg+xml", "FILE_TYPE_NOT_ALLOWED"],
    ["an SVG claimed as a PDF", svg, "application/pdf", "FILE_TYPE_NOT_ALLOWED"],
    ["a PNG claimed as a PDF", png, "application/pdf", "FILE_TYPE_NOT_ALLOWED"],
    ["a Word file by type", pdf(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "FILE_TYPE_NOT_ALLOWED"],
  ])("refuses %s and writes nothing", async (_label, bytes, claimedType, code) => {
    await expect(addClubDocument("club-1", { bytes, claimedType, fileName: "x" }, director, actor)).rejects.toMatchObject({ code });
    expect(mocks.writeStoredFile).not.toHaveBeenCalled();
    expect(p.clubDocument.create).not.toHaveBeenCalled();
  });

  it("accepts a PNG whose bytes match", async () => {
    await addClubDocument("club-1", { bytes: png, claimedType: "image/png", fileName: "plan.png" }, director, actor);
    expect(mocks.writeStoredFile).toHaveBeenCalledWith("club-documents/club-1", "png", expect.any(Uint8Array));
  });

  it("refuses a file the scanner rejects, and says so when it can't check", async () => {
    mocks.scan.mockResolvedValueOnce("REJECTED");
    await expect(addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, director, actor)).rejects.toMatchObject({ code: "FILE_REJECTED" });
    mocks.scan.mockRejectedValueOnce(new Error("down"));
    await expect(addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, director, actor)).rejects.toMatchObject({ code: "SCAN_UNAVAILABLE" });
    expect(mocks.writeStoredFile).not.toHaveBeenCalled();
  });

  it("refuses a file that would take the club past its total, before writing, and says what is left", async () => {
    p.clubDocument.aggregate.mockResolvedValue({ _count: { _all: 12 }, _sum: { byteSize: CLUB_DOCUMENTS_TOTAL_MAX_BYTES - 4 } });
    const error = await addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, director, actor).catch((caught) => caught);
    expect(error).toBeInstanceOf(ClubDocumentError);
    expect(error.code).toBe("TOTAL_LIMIT");
    expect(error.message).toContain("100 MB");
    expect(mocks.writeStoredFile).not.toHaveBeenCalled();
  });

  it("refuses the file after the last allowed one", async () => {
    p.clubDocument.aggregate.mockResolvedValue({ _count: { _all: CLUB_DOCUMENTS_PER_CLUB_MAX }, _sum: { byteSize: 100 } });
    await expect(addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, director, actor)).rejects.toMatchObject({ code: "COUNT_LIMIT" });
    expect(mocks.writeStoredFile).not.toHaveBeenCalled();
  });

  it("checks the limits again under the club's lock, and deletes the file it wrote when they are passed by then", async () => {
    p.clubDocument.aggregate
      .mockResolvedValueOnce({ _count: { _all: 1 }, _sum: { byteSize: 10 } })
      .mockResolvedValueOnce({ _count: { _all: 2 }, _sum: { byteSize: CLUB_DOCUMENTS_TOTAL_MAX_BYTES } });
    await expect(addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, director, actor)).rejects.toMatchObject({ code: "TOTAL_LIMIT" });
    expect(p.$executeRaw).toHaveBeenCalledTimes(1);
    expect(p.clubDocument.create).not.toHaveBeenCalled();
    expect(mocks.deleteAsset).toHaveBeenCalledWith("club-documents/club-1/generated.pdf");
  });

  it("deletes the stored file when the row can't be saved, and is refused if the feature was switched off meanwhile", async () => {
    p.clubDocument.create.mockRejectedValueOnce(new Error("db down"));
    await expect(addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, director, actor)).rejects.toThrow("db down");
    expect(mocks.deleteAsset).toHaveBeenCalledWith("club-documents/club-1/generated.pdf");
    p.clubOptionalFeature.findUnique.mockResolvedValueOnce(null);
    await expect(addClubDocument("club-1", { bytes: pdf(), claimedType: "application/pdf", fileName: "a.pdf" }, director, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(mocks.deleteAsset).toHaveBeenCalledTimes(2);
  });
});

describe("deleting", () => {
  it("deletes the row inside this club, audits ids, type and size, then deletes the file", async () => {
    p.clubDocument.findFirst.mockResolvedValue({ id: "doc-1", storageKey: "club-documents/club-1/generated.pdf", contentType: "application/pdf", byteSize: 8 });
    await deleteClubDocument("club-1", "doc-1", director, actor);
    expect(p.clubDocument.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "doc-1", organizationId: "club-1" } }));
    expect(p.clubDocument.deleteMany).toHaveBeenCalledWith({ where: { id: "doc-1", organizationId: "club-1" } });
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toEqual(expect.objectContaining({ action: "CLUB_DOCUMENT_DELETED", entityId: "doc-1", metadata: expect.objectContaining({ organizationId: "club-1", contentType: "application/pdf", byteSize: 8 }) }));
    expect(JSON.stringify(audit)).not.toMatch(/generated|budget/);
    expect(mocks.deleteAsset).toHaveBeenCalledWith("club-documents/club-1/generated.pdf");
  });

  it("gives another club's file, or a made-up id, the same not-found, and deletes nothing", async () => {
    p.clubDocument.findFirst.mockResolvedValue(null);
    await expect(deleteClubDocument("club-1", "doc-of-club-2", director, actor)).rejects.toMatchObject({ code: "DOCUMENT_NOT_FOUND" });
    expect(mocks.deleteAsset).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses a registrar and a club with the feature off", async () => {
    await expect(deleteClubDocument("club-1", "doc-1", registrar, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    await expect(deleteClubDocument("club-1", "doc-1", director, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(p.clubDocument.deleteMany).not.toHaveBeenCalled();
  });

  it("does not fail the request when the stored file is already gone", async () => {
    p.clubDocument.findFirst.mockResolvedValue({ id: "doc-1", storageKey: "club-documents/club-1/generated.pdf", contentType: "application/pdf", byteSize: 8 });
    mocks.deleteAsset.mockRejectedValueOnce(new Error("disk"));
    await expect(deleteClubDocument("club-1", "doc-1", director, actor)).resolves.toBeUndefined();
  });
});

describe("downloading", () => {
  const stored = { id: "doc-1", displayName: "Club budget.pdf", contentType: "application/pdf", storageKey: "club-documents/club-1/generated.pdf", byteSize: 8 };

  it("looks the file up inside the club, sends it as an attachment, never cached, and audits ids, type and size", async () => {
    p.clubDocument.findFirst.mockResolvedValue(stored);
    mocks.eventAssetResponse.mockResolvedValue(new Response("%PDF", { headers: { "Content-Type": "application/pdf" } }));
    const response = await clubDocumentResponse("club-1", "doc-1", director, actor);
    expect(p.clubDocument.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "doc-1", organizationId: "club-1" } }));
    expect(mocks.eventAssetResponse).toHaveBeenCalledWith({ displayName: "Club budget.pdf", contentType: "application/pdf", storageKey: "club-documents/club-1/generated.pdf" }, "attachment");
    expect(response?.headers.get("Cache-Control")).toBe("private, no-store");
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toEqual(expect.objectContaining({ action: "CLUB_DOCUMENT_DOWNLOADED", entityId: "doc-1" }));
    expect(JSON.stringify(audit)).not.toMatch(/budget|generated/);
  });

  it("answers null for another club's file, a stored type that is not allowed, and a file gone from disk; and sends nothing if the audit can't be written", async () => {
    p.clubDocument.findFirst.mockResolvedValueOnce(null);
    expect(await clubDocumentResponse("club-1", "doc-of-club-2", director, actor)).toBeNull();
    p.clubDocument.findFirst.mockResolvedValueOnce({ ...stored, contentType: "image/svg+xml" });
    expect(await clubDocumentResponse("club-1", "doc-1", director, actor)).toBeNull();
    p.clubDocument.findFirst.mockResolvedValueOnce(stored);
    mocks.eventAssetResponse.mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "ENOENT" }));
    expect(await clubDocumentResponse("club-1", "doc-1", director, actor)).toBeNull();
    p.clubDocument.findFirst.mockResolvedValueOnce(stored);
    mocks.eventAssetResponse.mockResolvedValueOnce(new Response("%PDF"));
    mocks.writeAuditLog.mockRejectedValueOnce(new Error("audit down"));
    await expect(clubDocumentResponse("club-1", "doc-1", director, actor)).rejects.toThrow("audit down");
  });

  it("refuses a registrar and a club with the feature off before reading anything", async () => {
    await expect(clubDocumentResponse("club-1", "doc-1", registrar, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    await expect(clubDocumentResponse("club-1", "doc-1", director, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(p.clubDocument.findFirst).not.toHaveBeenCalled();
  });
});

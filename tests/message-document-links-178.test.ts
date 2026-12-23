import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), findUnique: vi.fn(), writeStoredFileAt: vi.fn(), deleteAsset: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/events/asset-storage", () => ({ writeStoredFileAt: mocks.writeStoredFileAt, readAsset: vi.fn(), deleteAsset: mocks.deleteAsset }));
vi.mock("@/modules/communications/message-file-config", () => ({ messageFileEventQuotaMb: () => 200, messageFileEventQuotaBytes: () => 200 * 1024 * 1024 }));

import { documentLinkPath, documentLinkSection, findDocumentLink } from "@/modules/communications/document-links";
import { buildEmailParts, type DeliveryFileLink } from "@/modules/communications/email-attachments";
import { isProtectedDocumentName } from "@/modules/communications/message-file-rules";
import { copyOutboxFiles, createMessageFile, linkQueuedMessageFiles } from "@/modules/communications/message-files";

const NOW = new Date("2026-12-22T15:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const PDF = Buffer.from("%PDF-1.7 synthetic schedule");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mocks.getPrisma.mockReturnValue({ messageOutboxFile: { findUnique: mocks.findUnique } });
  mocks.writeStoredFileAt.mockImplementation(async (storageKey: string, bytes: Uint8Array) => ({ storageKey, byteSize: bytes.byteLength, checksum: "x" }));
});
afterEach(() => vi.useRealTimers());

function uploadClient({ latestVersion, submitted }: { latestVersion?: number; submitted?: boolean } = {}) {
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "file-new", createdAt: NOW, ...data }));
  const formFind = vi.fn(async () => (submitted ? { id: "up-1" } : null));
  const client = {
    $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(client)),
    $executeRaw: vi.fn(async () => 1),
    event: { findUnique: vi.fn(async () => ({ id: "event-1" })) },
    formUpload: { findFirst: formFind },
    messageFileUploadReservation: {
      aggregate: vi.fn(async () => ({ _count: { _all: 0 }, _sum: { sizeBytes: 0 } })),
      create: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    messageFileStorageCleanup: { aggregate: vi.fn(async () => ({ _sum: { sizeBytes: 0 } })) },
    messageFile: {
      aggregate: vi.fn(async () => ({ _count: { _all: 0 }, _sum: { sizeBytes: 0 }, _max: { versionNumber: latestVersion ?? null } })),
      create,
    },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  return { client, create, formFind };
}

describe("protected documents and versions (#178)", () => {
  it("names protected records but not the blank forms or maps staff hand out", () => {
    for (const name of ["Camper medical record.pdf", "CamperMedicalRecord.pdf", "health-history_2027.pdf", "medicalHistories2027.pdf", "Signed consent (Sam).pdf", "ConsentFormSigned.pdf", "medical_release_SIGNED.pdf", "Signed parent release.pdf", "Insurance card - Sam.pdf", "CertificateOfInsurance.pdf", "Background check results.pdf", "BackgroundCheck.pdf", "incident_report.pdf", "Restricted notes.pdf", "Master Guide medical records.pdf", "MasterGuide_insurance_cards.pdf", "Master Guide signed consent forms.pdf", "Master Guide background checks.pdf", "Sam Blank medical record.pdf", "Signed medical release instructions.pdf", "How to Sam signed consent.pdf", "Insurance guide for Sam.pdf", "Blank, Sam medical record.pdf", "Blank_Sam_insurance_card.pdf", "Medical record - Sam Guide.pdf", "Insurance card Sam Guide 2.pdf"]) {
      expect(isProtectedDocumentName(name), name).toBe(true);
    }
    for (const name of ["Medical release form.pdf", "Parent consent form.pdf", "Health fair map.pdf", "Weekend schedule.pdf", "How to file an insurance claim.pdf", "Blank medical history form.pdf", "Incident report template.pdf", "Unsigned release form.pdf", "Master Guide schedule.pdf", "Insurance guide.pdf", "Medical history guidelines 2027.pdf", "Health record instructions v2.docx", "Master Guide insurance instructions.pdf", "Blank insurance form.pdf", "Medical history form (blank).pdf", "Incident report form blank.pdf", "Instructions for background check.pdf", "Guide to insurance.pdf", "Template incident report.pdf", "2027 How to complete your background check.pdf", "Background check instructions for volunteers.pdf", "Incident report templates.pdf", "Insurance guides.pdf"]) {
      expect(isProtectedDocumentName(name), name).toBe(false);
    }
  });

  it("refuses a protected name before anything is stored", async () => {
    const { client, create } = uploadClient();
    await expect(createMessageFile("event-1", new File([PDF], "incident report.pdf"), "staff-1", "attachment", client as never)).rejects.toMatchObject({ code: "FILE_PROTECTED" });
    expect(create).not.toHaveBeenCalled();
    expect(mocks.writeStoredFileAt).not.toHaveBeenCalled();
  });

  it("refuses the very bytes of a file a registrant submitted, whatever it is called", async () => {
    const { client, create, formFind } = uploadClient({ submitted: true });
    await expect(createMessageFile("event-1", new File([PDF], "schedule.pdf"), "staff-1", "attachment", client as never)).rejects.toMatchObject({ code: "FILE_PROTECTED" });
    expect(formFind).toHaveBeenCalledWith({
      where: { checksum: createHash("sha256").update(PDF).digest("hex"), purpose: { in: expect.arrayContaining(["SIGNED_FORM", "MEDICAL_DOCUMENT"]) } },
      select: { id: true },
    });
    expect(formFind).not.toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ purpose: { in: expect.arrayContaining(["GENERAL_DOCUMENT"]) } }) }));
    expect(create).not.toHaveBeenCalled();
  });

  it("numbers a re-upload of the same name as the next version and records the link choice", async () => {
    const { client, create } = uploadClient({ latestVersion: 2 });
    const record = await createMessageFile("event-1", new File([PDF], "schedule.pdf"), "staff-1", "attachment", client as never, { linkExpiryDays: 30 });
    expect(record).toMatchObject({ versionNumber: 3, linkExpiryDays: 30 });
    expect(create.mock.calls[0]![0].data).toMatchObject({ versionNumber: 3, linkExpiryDays: 30 });
    expect(client.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ metadata: { files: [{ filename: "schedule.pdf", sizeBytes: PDF.byteLength, versionNumber: 3, linkExpiryDays: 30 }] } }) });
  });
});

describe("per-message snapshot and expiry (#178)", () => {
  function queueClient(availableAt: Date) {
    const createMany = vi.fn<(args: { data: Array<Record<string, unknown>> }) => Promise<{ count: number }>>(async () => ({ count: 1 }));
    const tx = {
      messageOutbox: { findMany: vi.fn(async () => [{ id: "m1", templateVersionId: "v1", bodyHtmlSnapshot: null, availableAt }]) },
      messageTemplateVersionFile: { findMany: vi.fn(async () => [{ templateVersionId: "v1", fileId: "linked" }, { templateVersionId: "v1", fileId: "attached" }]) },
      messageFile: { findMany: vi.fn(async () => [{ id: "linked", sizeBytes: 10, linkExpiryDays: 7 }, { id: "attached", sizeBytes: 10, linkExpiryDays: null }]) },
      messageOutboxFile: { createMany },
    };
    return { tx, createMany };
  }

  it("records the exact file, a link id and an end at the close of the named conference day", async () => {
    const later = new Date(NOW.getTime() + 3 * DAY);
    const { tx, createMany } = queueClient(later);
    await linkQueuedMessageFiles(tx as never, { eventId: "event-1", messageIds: ["m1"] });
    const rows = createMany.mock.calls[0]![0].data;
    expect(rows[0]).toMatchObject({ fileId: "linked", disposition: "LINK", linkExpiresAt: new Date("2027-01-02T05:59:59.999Z") });
    expect(rows[0]!.linkId).toMatch(/^[0-9a-f]{32}$/);
    expect(rows[1]).toMatchObject({ fileId: "attached", disposition: "ATTACHMENT" });
    expect(rows[1]).not.toHaveProperty("linkId");
  });

  it("gives a resend the same file but its own link and end", async () => {
    const createMany = vi.fn<(args: { data: Array<Record<string, unknown>> }) => Promise<{ count: number }>>(async () => ({ count: 1 }));
    const tx = { messageOutboxFile: { findMany: vi.fn(async () => [{ fileId: "linked", disposition: "LINK", position: 0, file: { linkExpiryDays: 30 } }]), createMany } };
    await copyOutboxFiles(tx as never, "m1", "m2");
    const [row] = createMany.mock.calls[0]![0].data;
    expect(row).toMatchObject({ messageOutboxId: "m2", fileId: "linked", disposition: "LINK", linkExpiresAt: new Date("2027-01-22T05:59:59.999Z") });
    expect(row!.linkId).toBeTruthy();
  });
});

const linkRow: DeliveryFileLink = {
  disposition: "LINK",
  linkId: "0123456789abcdef0123456789abcdef",
  linkExpiresAt: new Date(NOW.getTime() + 7 * DAY),
  file: { id: "linked", filename: "Map <north>.pdf", contentType: "application/pdf", sizeBytes: 10, sha256: "x", storageKey: "k" },
};

describe("delivery (#178)", () => {
  it("adds the signed link to both parts, escapes the name, and attaches nothing", async () => {
    const section = documentLinkSection([linkRow], "https://events.imsda.test", NOW)!;
    const url = `https://events.imsda.test${documentLinkPath(linkRow.linkId!)}`;
    expect(section.text).toContain(url);
    expect(section.html).toContain(`href="${url}"`);
    expect(section.html).toContain("Map &lt;north&gt;.pdf");
    const parts = await buildEmailParts({ bodyHtml: "<p>Hi</p>", files: [linkRow] }, { readFile: vi.fn(), renderQrPng: vi.fn(), appOrigin: () => null });
    expect(parts.attachments).toEqual([]);
  });

  it("refuses to send a message whose link has already ended", () => {
    expect(() => documentLinkSection([linkRow], "https://events.imsda.test", linkRow.linkExpiresAt!)).toThrow(/expired/);
  });
});

describe("opening a link (#178)", () => {
  const token = () => documentLinkPath(linkRow.linkId!).replace("/documents/", "");
  const stored = { disposition: "LINK", linkExpiresAt: linkRow.linkExpiresAt, file: { filename: "Map.pdf", contentType: "application/pdf", storageKey: "k", sizeBytes: 10 } };

  it("works until the recorded end, then says expired", async () => {
    mocks.findUnique.mockResolvedValue(stored);
    expect(await findDocumentLink(token())).toMatchObject({ state: "available" });
    expect(await findDocumentLink(token(), linkRow.linkExpiresAt!)).toEqual({ state: "expired" });
  });

  it("reads nothing for a token it did not sign", async () => {
    const forged = `${linkRow.linkId}.${"A".repeat(43)}`;
    expect(await findDocumentLink(forged)).toEqual({ state: "unknown" });
    expect(await findDocumentLink("nonsense")).toEqual({ state: "unknown" });
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });
});

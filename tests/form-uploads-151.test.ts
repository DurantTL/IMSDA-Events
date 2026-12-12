import { mkdtempSync, existsSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const storageDir = mkdtempSync(path.join(os.tmpdir(), "form-uploads-151-"));
process.env.ASSET_STORAGE_DIR = storageDir;

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  settings: [] as Row[],
  uploads: [] as Row[],
  audits: [] as Row[],
  forms: [{ id: "form_1", eventId: "event_1" }] as Row[],
  event: { startsAt: new Date("2027-06-12T15:00:00Z"), timezone: "America/Chicago" },
}));

function fakeClient() {
  const client = {
    $transaction: async (operation: (tx: unknown) => unknown) => operation(client),
    registrationForm: { findFirst: async ({ where }: { where: Row }) => db.forms.find((form) => form.id === where.id && form.eventId === where.eventId) ?? null },
    event: { findUnique: async () => db.event },
    formUploadFieldSetting: {
      findUnique: async ({ where }: { where: { registrationFormId_fieldKey: Row } }) =>
        db.settings.find((row) => row.registrationFormId === where.registrationFormId_fieldKey.registrationFormId && row.fieldKey === where.registrationFormId_fieldKey.fieldKey) ?? null,
      upsert: async ({ where, create, update }: { where: { registrationFormId_fieldKey: Row }; create: Row; update: Row }) => {
        const existing = db.settings.find((row) => row.registrationFormId === where.registrationFormId_fieldKey.registrationFormId && row.fieldKey === where.registrationFormId_fieldKey.fieldKey);
        if (existing) return Object.assign(existing, update);
        const row = { id: `setting_${db.settings.length + 1}`, ...create };
        db.settings.push(row);
        return row;
      },
    },
    formUpload: {
      create: async ({ data }: { data: Row }) => {
        const row = { id: `upload_${db.uploads.length + 1}`, heldAt: null, ...data };
        db.uploads.push(row);
        return row;
      },
      findFirst: async ({ where }: { where: Row }) => db.uploads.find((row) => row.id === where.id && row.eventId === where.eventId) ?? null,
      findMany: async ({ where }: { where: { expiresAt: { lte: Date }; heldAt: null } }) =>
        db.uploads.filter((row) => (row.expiresAt as Date) <= where.expiresAt.lte && row.heldAt === null),
      delete: async ({ where }: { where: { id: string } }) => {
        db.uploads.splice(db.uploads.findIndex((row) => row.id === where.id), 1);
      },
    },
  };
  return client;
}

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => fakeClient() }));
vi.mock("@/modules/audit/audit-service", () => ({
  writeAuditLog: async (entry: Row) => {
    db.audits.push(entry);
    return entry;
  },
}));

import {
  FORM_UPLOAD_PURPOSES,
  FormUploadError,
  PROTECTED_FORM_UPLOAD_PURPOSES,
  formUploadRetention,
  validateFormUploadSetting,
  type FormUploadActor,
} from "@/modules/form-uploads/policy";
import { createFormUploadAccessToken, verifyFormUploadAccessToken } from "@/modules/form-uploads/access-token";
import {
  deleteExpiredFormUploads,
  issueFormUploadAccess,
  readFormUpload,
  saveFormUploadFieldSetting,
  storeFormUpload,
  verifyFormUploadBytes,
} from "@/modules/form-uploads/repository";

const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(200, 1)]);
const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(100, 2)]);
const rules = { allowedTypes: ["application/pdf", "image/png"], maxBytes: 1024 };
const goodSetting = {
  fieldKey: "signed_release",
  fieldLabel: "Signed release form",
  purpose: "SIGNED_FORM",
  retentionRule: "SAME_YEAR",
  authorizedRoles: ["REGISTRATION_MANAGER"],
  allowedTypes: ["application/pdf", "image/png"],
  maxBytes: 1024,
};
const registrar: FormUploadActor = { userId: "user_reg", eventRole: "REGISTRATION_MANAGER" };
const checkIn: FormUploadActor = { userId: "user_check", eventRole: "CHECK_IN_STAFF" };
const admin: FormUploadActor = { userId: "user_admin", globalRole: "SYSTEM_ADMIN", eventRole: null };

async function enabledField() {
  await saveFormUploadFieldSetting({ ...goodSetting, eventId: "event_1", registrationFormId: "form_1", enabled: true }, "user_staff");
}
const upload = (bytes: Buffer = pdf, claimedType = "application/pdf", fileName = "../../etc/passwd.pdf") => ({ bytes, claimedType, fileName });
const submit = (bytes?: Buffer, claimedType?: string) =>
  storeFormUpload({ eventId: "event_1", registrationFormId: "form_1", fieldKey: "signed_release", upload: upload(bytes, claimedType) });

function storedFiles() {
  return existsSync(storageDir) ? readdirSync(storageDir, { recursive: true }).filter((entry) => String(entry).endsWith(".pdf") || String(entry).endsWith(".png")) : [];
}

beforeEach(() => {
  db.settings.length = 0;
  db.uploads.length = 0;
  db.audits.length = 0;
  rmSync(storageDir, { recursive: true, force: true });
});
afterAll(() => rmSync(storageDir, { recursive: true, force: true }));

describe("protected purposes (#151)", () => {
  it.each(PROTECTED_FORM_UPLOAD_PURPOSES)("refuses %s and stores no setting", async (purpose) => {
    await expect(saveFormUploadFieldSetting({ ...goodSetting, purpose, eventId: "event_1", registrationFormId: "form_1", enabled: true }, "user_staff"))
      .rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    expect(db.settings).toHaveLength(0);
  });

  it("refuses a field whose own name or label reads as a health document, whatever purpose was declared", () => {
    expect(() => validateFormUploadSetting({ ...goodSetting, fieldKey: "insurance_card_front" })).toThrow(FormUploadError);
    expect(() => validateFormUploadSetting({ ...goodSetting, fieldLabel: "Upload your child's immunization record" })).toThrow(expect.objectContaining({ code: "PURPOSE_PROTECTED" }));
  });

  it("refuses a purpose nobody approved, and accepts every approved one", () => {
    expect(() => validateFormUploadSetting({ ...goodSetting, purpose: "ANYTHING" })).toThrow(expect.objectContaining({ code: "PURPOSE_NOT_ALLOWED" }));
    for (const purpose of Object.keys(FORM_UPLOAD_PURPOSES)) expect(validateFormUploadSetting({ ...goodSetting, purpose }).purpose).toBe(purpose);
  });

  it("refuses a stored setting whose label turns out to be a health document, so no file is written", async () => {
    db.settings.push({ id: "s", eventId: "event_1", registrationFormId: "form_1", fieldKey: "signed_release", fieldLabel: "Medical form", enabled: true, purpose: "SIGNED_FORM", allowedTypes: ["application/pdf"], maxBytes: 1024, authorizedRoles: ["EVENT_ADMIN"] });
    await expect(submit()).rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    expect(storedFiles()).toHaveLength(0);
  });
});

describe("setting validation", () => {
  it("requires roles, types and a sane size, and never offers kitchen staff", () => {
    expect(() => validateFormUploadSetting({ ...goodSetting, authorizedRoles: [] })).toThrow(expect.objectContaining({ code: "ROLES_REQUIRED" }));
    expect(() => validateFormUploadSetting({ ...goodSetting, authorizedRoles: ["KITCHEN_STAFF"] })).toThrow(expect.objectContaining({ code: "ROLE_NOT_ALLOWED" }));
    expect(() => validateFormUploadSetting({ ...goodSetting, allowedTypes: ["image/svg+xml"] })).toThrow(expect.objectContaining({ code: "TYPE_NOT_ALLOWED" }));
    expect(() => validateFormUploadSetting({ ...goodSetting, allowedTypes: [] })).toThrow(expect.objectContaining({ code: "TYPES_REQUIRED" }));
    expect(() => validateFormUploadSetting({ ...goodSetting, maxBytes: 11 * 1024 * 1024 })).toThrow(expect.objectContaining({ code: "SIZE_LIMIT_INVALID" }));
    expect(() => validateFormUploadSetting({ ...goodSetting, retentionRule: "FOREVER" })).toThrow(expect.objectContaining({ code: "RETENTION_RULE_NOT_ALLOWED" }));
  });

  it("is off until a setting is saved enabled, and saving audits ids only", async () => {
    await expect(submit()).rejects.toMatchObject({ code: "FIELD_NOT_FOUND" });
    await saveFormUploadFieldSetting({ ...goodSetting, eventId: "event_1", registrationFormId: "form_1", enabled: false }, "user_staff");
    await expect(submit()).rejects.toMatchObject({ code: "UPLOADS_OFF" });
    expect(storedFiles()).toHaveLength(0);
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_SETTING_SAVED" });
  });

  it("refuses a form that belongs to another event", async () => {
    await expect(saveFormUploadFieldSetting({ ...goodSetting, eventId: "event_2", registrationFormId: "form_1", enabled: true }, "u")).rejects.toMatchObject({ code: "FIELD_NOT_FOUND" });
  });
});

describe("content checks", () => {
  it("refuses an oversized file, an empty file, a type the field does not list, and a type that disagrees with the bytes", () => {
    expect(() => verifyFormUploadBytes(Buffer.alloc(1025, 1), "application/pdf", rules)).toThrow(expect.objectContaining({ code: "FILE_TOO_LARGE" }));
    expect(() => verifyFormUploadBytes(Buffer.alloc(0), "application/pdf", rules)).toThrow(expect.objectContaining({ code: "FILE_EMPTY" }));
    expect(() => verifyFormUploadBytes(pdf, "image/png", rules)).toThrow(expect.objectContaining({ code: "FILE_TYPE_NOT_ALLOWED" }));
    expect(() => verifyFormUploadBytes(png, "application/pdf", rules)).toThrow(expect.objectContaining({ code: "FILE_TYPE_NOT_ALLOWED" }));
    expect(() => verifyFormUploadBytes(Buffer.from("<svg onload=alert(1)/>"), "image/svg+xml", rules)).toThrow(expect.objectContaining({ code: "FILE_TYPE_NOT_ALLOWED" }));
    expect(() => verifyFormUploadBytes(Buffer.from("MZ not a document"), "application/octet-stream", rules)).toThrow(expect.objectContaining({ code: "FILE_TYPE_NOT_ALLOWED" }));
    expect(() => verifyFormUploadBytes(pdf, "application/pdf", { allowedTypes: ["image/png"], maxBytes: 1024 })).toThrow(expect.objectContaining({ code: "FILE_TYPE_NOT_ALLOWED" }));
    expect(verifyFormUploadBytes(pdf, "application/pdf", rules)).toBe("application/pdf");
  });

  it("writes nothing for a refused upload, and stores a generated key for an accepted one", async () => {
    await enabledField();
    await expect(submit(Buffer.alloc(2000, 1))).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
    await expect(submit(png, "application/pdf")).rejects.toMatchObject({ code: "FILE_TYPE_NOT_ALLOWED" });
    expect(storedFiles()).toHaveLength(0);
    expect(db.uploads).toHaveLength(0);
    await submit();
    const row = db.uploads[0]!;
    expect(row.storageKey).toMatch(/^form-uploads\/event_1\/[0-9a-f-]{36}\.pdf$/);
    expect(String(row.storageKey)).not.toContain("passwd");
    expect(row.displayName).not.toContain("/");
    expect(row).toMatchObject({ contentType: "application/pdf", retentionYear: 2027, purpose: "SIGNED_FORM" });
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_ADDED" });
  });
});

describe("retention year", () => {
  it("expires at the start of the next year in the event's time zone", () => {
    const { retentionYear, expiresAt } = formUploadRetention(new Date("2027-06-12T15:00:00Z"), "America/Chicago");
    expect(retentionYear).toBe(2027);
    expect(expiresAt.toISOString()).toBe("2028-01-01T06:00:00.000Z");
  });

  it("uses the event's local year, not the UTC one", () => {
    expect(formUploadRetention(new Date("2028-01-01T03:00:00Z"), "America/Chicago").retentionYear).toBe(2027);
  });
});

describe("short-lived authorized access", () => {
  const now = new Date("2027-06-13T12:00:00Z");

  it("refuses and audits a role the field does not name, and issues no token", async () => {
    await enabledField();
    await submit();
    await expect(issueFormUploadAccess({ eventId: "event_1", uploadId: "upload_1", actor: checkIn, now })).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_ACCESS_DENIED", actorUserId: "user_check" });
  });

  it("serves a named role and a system administrator, audits the read, and never caches", async () => {
    await enabledField();
    await submit();
    for (const actor of [registrar, admin]) {
      const { token } = await issueFormUploadAccess({ eventId: "event_1", uploadId: "upload_1", actor, now });
      const response = await readFormUpload({ eventId: "event_1", uploadId: "upload_1", token, actor, now });
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("Content-Disposition")).toMatch(/^attachment/);
      expect(Buffer.from(await response.arrayBuffer()).equals(pdf)).toBe(true);
    }
    expect(db.audits.filter((entry) => entry.action === "FORM_UPLOAD_READ")).toHaveLength(2);
  });

  it("refuses an expired token, another person's token, a tampered token and another event's id", async () => {
    await enabledField();
    await submit();
    const { token } = await issueFormUploadAccess({ eventId: "event_1", uploadId: "upload_1", actor: registrar, now });
    const later = new Date(now.getTime() + 61_000);
    await expect(readFormUpload({ eventId: "event_1", uploadId: "upload_1", token, actor: registrar, now: later })).rejects.toMatchObject({ code: "ACCESS_EXPIRED" });
    await expect(readFormUpload({ eventId: "event_1", uploadId: "upload_1", token, actor: admin, now })).rejects.toMatchObject({ code: "ACCESS_INVALID" });
    await expect(readFormUpload({ eventId: "event_1", uploadId: "upload_1", token: `${token}x`, actor: registrar, now })).rejects.toMatchObject({ code: "ACCESS_INVALID" });
    await expect(readFormUpload({ eventId: "event_1", uploadId: "upload_1", token: "", actor: registrar, now })).rejects.toMatchObject({ code: "ACCESS_INVALID" });
    await expect(readFormUpload({ eventId: "event_2", uploadId: "upload_1", token, actor: registrar, now })).rejects.toMatchObject({ code: "UPLOAD_NOT_FOUND" });
    expect(db.audits.some((entry) => entry.action === "FORM_UPLOAD_READ")).toBe(false);
  });

  it("checks the role again when the token is used", async () => {
    await enabledField();
    await submit();
    const { token } = await issueFormUploadAccess({ eventId: "event_1", uploadId: "upload_1", actor: registrar, now });
    await expect(readFormUpload({ eventId: "event_1", uploadId: "upload_1", token, actor: { ...registrar, eventRole: "READ_ONLY_STAFF" }, now })).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  });

  it("makes tokens that last 60 seconds and name one file and one person", () => {
    const { token, expiresAt } = createFormUploadAccessToken({ uploadId: "u", userId: "p", now });
    expect(expiresAt.getTime() - now.getTime()).toBe(60_000);
    expect(() => verifyFormUploadAccessToken(token, { uploadId: "other", userId: "p", now })).toThrow(FormUploadError);
    expect(token).not.toContain("form-uploads");
  });

  it("never puts the file name or storage key in any audit entry", async () => {
    await enabledField();
    await submit();
    const { token } = await issueFormUploadAccess({ eventId: "event_1", uploadId: "upload_1", actor: registrar, now });
    await readFormUpload({ eventId: "event_1", uploadId: "upload_1", token, actor: registrar, now });
    const text = JSON.stringify(db.audits);
    expect(text).not.toContain("storageKey");
    expect(text).not.toContain(String(db.uploads[0]!.storageKey));
    expect(text).not.toContain("passwd");
  });
});

describe("retention deletion", () => {
  it("deletes expired files and rows, keeps held and not-yet-expired ones, and audits each deletion", async () => {
    await enabledField();
    await submit();
    await submit();
    await submit();
    db.uploads[0]!.expiresAt = new Date("2028-01-01T06:00:00Z");
    db.uploads[1]!.expiresAt = new Date("2028-01-01T06:00:00Z");
    db.uploads[1]!.heldAt = new Date("2027-12-01T00:00:00Z");
    db.uploads[2]!.expiresAt = new Date("2029-01-01T06:00:00Z");
    expect(storedFiles()).toHaveLength(3);
    const before = new Date("2027-12-31T23:00:00Z");
    expect(await deleteExpiredFormUploads(before)).toEqual({ deleted: 0, remaining: 0 });
    expect(await deleteExpiredFormUploads(new Date("2028-01-02T00:00:00Z"))).toEqual({ deleted: 1, remaining: 0 });
    expect(db.uploads.map((row) => row.id)).toEqual(["upload_2", "upload_3"]);
    expect(storedFiles()).toHaveLength(2);
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_EXPIRED_DELETED", entityId: "upload_1" });
  });
});

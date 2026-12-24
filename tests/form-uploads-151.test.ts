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
  event: { startsAt: new Date("2027-06-12T15:00:00Z"), endsAt: new Date("2027-06-14T17:00:00Z"), timezone: "America/Chicago" },
  versions: [] as Row[],
  failCreate: false,
  registration: null as Row | null,
  registrations: [] as Row[],
  operations: [] as Row[],
  moves: [] as Row[],
  edits: [] as Row[],
  imports: [] as Row[],
  currentAttendees: [] as Row[],
  formerPeople: [] as Row[],
  /** Runs just before a row is locked for deletion, to stand in for something happening during a run. */
  beforeLock: null as ((id: string) => void) | null,
}));

/** Applies a Prisma-style where to a plain object, so a wrong query shows up as a wrong result. */
function matches(row: unknown, where: unknown): boolean {
  // A Prisma JSON filter: a path into the value, then `equals` or `array_contains` (objects, matched by their keys).
  if (where && typeof where === "object" && "path" in where) {
    const filter = where as { path: string[]; equals?: unknown; array_contains?: Row[] };
    const value = filter.path.reduce<unknown>((current, key) => (current as Row | undefined)?.[key], row);
    if (filter.array_contains) return Array.isArray(value) && filter.array_contains.every((part) => value.some((item) => Object.entries(part).every(([key, expected]) => (item as Row)[key] === expected)));
    return value === filter.equals;
  }
  if (where === null || typeof where !== "object" || where instanceof Date) return row === where;
  return Object.entries(where as Row).every(([key, expected]) => {
    if (key === "AND") return (expected as unknown[]).every((part) => matches(row, part));
    if (key === "OR") return (expected as unknown[]).some((part) => matches(row, part));
    if (key === "in") return (expected as unknown[]).includes(row);
    if (key === "not") return !matches(row, expected);
    if (key === "lte") return (row as Date) <= (expected as Date);
    if (key === "some") return (row as unknown[]).some((item) => matches(item, expected));
    if (key === "every") return (row as unknown[]).every((item) => matches(item, expected));
    return matches((row as Row)[key], expected);
  });
}
const uploadRows = (where: unknown) => db.uploads.filter((row) => matches({ ...row, event: db.event }, where));

const releaseField = { key: "signed_release", label: "Signed release form", helpText: "", type: "FILE" };
function formVersions(field: Row = releaseField, sectionTitle = "Paperwork", statuses: string[] = ["PUBLISHED"]) {
  return statuses.map((status, index) => ({ status, versionNumber: index + 1, definition: { sections: [{ title: sectionTitle, fields: [field] }] } }));
}

function fakeClient() {
  const client = {
    $transaction: async (operation: (tx: unknown) => unknown) => operation(client),
    registrationForm: { findFirst: async ({ where }: { where: Row }) => db.forms.find((form) => form.id === where.id && form.eventId === where.eventId) ?? null },
    event: { findUnique: async () => db.event },
    $executeRaw: async () => 1,
    $queryRaw: async (_sql: TemplateStringsArray, id: string) => {
      db.beforeLock?.(id);
      return db.uploads.filter((row) => row.id === id).map((row) => ({ heldAt: row.heldAt }));
    },
    registration: {
      findFirst: async ({ where }: { where: Row }) => (db.registration && db.registration.id === where.id && db.registration.eventId === where.eventId ? db.registration : null),
      findMany: async ({ where }: { where: Row }) => db.registrations.filter((row) => matches(row, where))
        .map((row) => ({ ...row, eventId: "event_1", confirmationCode: String(row.id).toUpperCase(), event: { name: "Synthetic Retreat" } })),
    },
    registrationFormVersion: {
      findFirst: async ({ where }: { where: { status: string } }) => db.versions.find((version) => version.status === where.status) ?? null,
      findMany: async ({ where }: { where: { status: { in: string[] } } }) => db.versions.filter((version) => where.status.in.includes(version.status as string)),
    },
    registrationOperation: { findMany: async ({ where }: { where: Row }) => db.operations.filter((row) => matches(row, where)) },
    memberTransferRegistrationMove: { findMany: async ({ where }: { where: Row }) => db.moves.filter((row) => matches(row, where)) },
    auditLog: { findMany: async ({ where }: { where: Row }) => db.edits.filter((row) => matches(row, where)) },
    importRecord: { findMany: async ({ where }: { where: Row }) => db.imports.filter((row) => matches(row, where)) },
    registrationAttendee: {
      findMany: async ({ where }: { where: Row }) => db.currentAttendees.filter((row) => matches(row, where)),
      findFirst: async ({ where }: { where: Row }) => db.currentAttendees.find((row) => matches(row, where)) ?? null,
    },
    person: {
      findMany: async ({ where }: { where: Row }) => db.registrations
        .flatMap((row) => [row.accountHolderPerson as Row, ...(row.attendees as Row[]).map((item) => item.person as Row)])
        .concat(db.formerPeople)
        .filter((person) => matches(person, where)),
    },
    formUploadFieldSetting: {
      findMany: async ({ where }: { where: Row }) => db.settings.filter((row) => row.eventId === where.eventId && (where.enabled === undefined || row.enabled === where.enabled)),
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
      count: async ({ where }: { where: Row }) => uploadRows(where).length,
      aggregate: async ({ where }: { where: Row }) => ({ _sum: { byteSize: uploadRows(where).reduce((sum, row) => sum + Number(row.byteSize), 0) || null } }),
      deleteMany: async ({ where }: { where: { id: string } }) => {
        const index = db.uploads.findIndex((row) => row.id === where.id && row.heldAt === null);
        if (index >= 0) db.uploads.splice(index, 1);
        return { count: index >= 0 ? 1 : 0 };
      },
      create: async ({ data }: { data: Row }) => {
        if (db.failCreate) throw new Error("synthetic row save failure");
        const row = { id: `upload_${db.uploads.length + 1}`, heldAt: null, ...data };
        db.uploads.push(row);
        return row;
      },
      findFirst: async ({ where }: { where: Row }) => uploadRows(where)[0] ?? null,
      findMany: async ({ where, take, cursor }: { where: Row; take?: number; cursor?: { id: string } }) => {
        const rows = uploadRows(where).sort((x, y) => String(x.id).localeCompare(String(y.id)));
        const start = cursor ? rows.findIndex((row) => row.id === cursor.id) + 1 : 0;
        return rows.slice(start, take === undefined ? undefined : start + take)
          .map((row) => ({ createdAt: new Date("2027-05-01T00:00:00Z"), ...row, event: { endsAt: db.event.endsAt, timezone: db.event.timezone } }));
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const rows = uploadRows(where);
        rows.forEach((row) => Object.assign(db.uploads.find((stored) => stored.id === row.id)!, data));
        return { count: rows.length };
      },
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
  formFieldIsHealthField,
  formUploadRetention,
  mayManageFormUploadHolds,
  readsAsHealthDocument,
  validateFormUploadSetting,
  type FormUploadActor,
} from "@/modules/form-uploads/policy";
import { createFormUploadAccessToken, verifyFormUploadAccessToken } from "@/modules/form-uploads/access-token";
import {
  countFormUploadsForPerson,
  countFormUploadsOnRegistrationsOf,
  deleteExpiredFormUploads,
  issueFormUploadAccess,
  placeFormUploadHold,
  readFormUpload,
  releaseFormUploadHold,
  removeFormUploadsForPerson,
  saveFormUploadFieldSetting,
  storeFormUpload,
  verifyFormUploadBytes,
  listRegistrationFormUploads,
} from "@/modules/form-uploads/repository";
import { addRegistrantUpload, getRegistrantUploadFields, listEnabledUploadFieldKeys, removeRegistrantUpload } from "@/modules/form-uploads/registrant";
import { formUploadScanner, noScanner } from "@/modules/form-uploads/scan";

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
  db.registrations.length = 0;
  db.operations.length = 0;
  db.moves.length = 0;
  db.formerPeople.length = 0;
  db.edits.length = 0;
  db.imports.length = 0;
  db.currentAttendees.length = 0;
  db.beforeLock = null;
  db.versions.length = 0;
  db.versions.push(...formVersions());
  db.failCreate = false;
  db.registration = { id: "reg_1", eventId: "event_1", status: "SUBMITTED", clubRegistration: null, event: db.event, publicFormSubmission: { formVersion: { formId: "form_1" } } };
  formUploadScanner.scan = noScanner;
  db.event.endsAt = new Date("2027-06-14T17:00:00Z");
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

  it("refuses a field that is not on the form, whatever key and label the client sends", async () => {
    await expect(saveFormUploadFieldSetting({ ...goodSetting, fieldKey: "made_up_key", fieldLabel: "Signed release form", eventId: "event_1", registrationFormId: "form_1", enabled: true }, "u")).rejects.toMatchObject({ code: "FIELD_NOT_FOUND" });
    expect(db.settings).toHaveLength(0);
  });

  it("checks the form's real label, not the client's: a health field sent with an innocent label is refused", async () => {
    db.versions.length = 0;
    db.versions.push(...formVersions({ key: "doc_upload", label: "Upload your child's insurance card", helpText: "", type: "TEXT" }));
    await expect(saveFormUploadFieldSetting({ ...goodSetting, fieldKey: "doc_upload", fieldLabel: "Signed release form", eventId: "event_1", registrationFormId: "form_1", enabled: true }, "u")).rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    expect(db.settings).toHaveLength(0);
  });

  it("refuses on the real help text and section title, a sensitive flag, and the builder's health rule", async () => {
    const attempt = async (field: Row, sectionTitle = "Paperwork", statuses?: string[]) => {
      db.versions.length = 0;
      db.versions.push(...formVersions(field, sectionTitle, statuses));
      return saveFormUploadFieldSetting({ ...goodSetting, fieldKey: String(field.key), eventId: "event_1", registrationFormId: "form_1", enabled: true }, "u");
    };
    await expect(attempt({ key: "upload_one", label: "Upload a file", helpText: "A copy of the vaccination card, please.", type: "TEXT" })).rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    await expect(attempt({ key: "upload_two", label: "Upload a file", helpText: "", type: "TEXT" }, "Medical information")).rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    await expect(attempt({ key: "upload_three", label: "Upload a file", helpText: "", type: "TEXT", sensitive: true })).rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    await expect(attempt({ key: "upload_four", label: "Dietary needs sheet", helpText: "", type: "TEXT" })).rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    // A health reading in either the draft or the published copy refuses the field.
    await expect(attempt({ key: "upload_five", label: "Upload a file", helpText: "Immunization record", type: "TEXT" }, "Paperwork", ["DRAFT"])).rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    expect(db.settings).toHaveLength(0);
  });

  it("splits camelCase keys and catches run-together and spelled-out health document words", () => {
    for (const key of ["insuranceCard", "proofOfInsurance", "RxCard", "immunizationRecord", "proofofinsurance", "covid-test-result", "shotRecord", "hospitalForm", "medicalRelease"]) {
      expect(readsAsHealthDocument(key, "Upload"), key).toBe(true);
    }
    for (const label of ["Insurance card", "Proof of insurance", "Rx card", "Hospital form", "Shot record", "Immunization certificate", "COVID test result", "Doctor's note", "Physician statement"]) {
      expect(readsAsHealthDocument("upload", label), label).toBe(true);
    }
    for (const [key, label] of [["signed_release", "Signed release form"], ["photoUpload", "Club photo"], ["travelForm", "Travel paperwork"], ["contest_results", "Contest results"]]) {
      expect(readsAsHealthDocument(key!, label!), `${key} ${label}`).toBe(false);
    }
    expect(formFieldIsHealthField({ key: "k", label: "Signed release form", helpText: "", type: "TEXT" })).toBe(false);
    expect(formFieldIsHealthField({ key: "k", label: "Signed release form", helpText: "", type: "TEXT", sensitive: true })).toBe(true);
  });

  it("refuses a purpose nobody approved, and accepts every approved one", () => {
    expect(() => validateFormUploadSetting({ ...goodSetting, purpose: "ANYTHING" })).toThrow(expect.objectContaining({ code: "PURPOSE_NOT_ALLOWED" }));
    for (const purpose of Object.keys(FORM_UPLOAD_PURPOSES)) expect(validateFormUploadSetting({ ...goodSetting, purpose }).purpose).toBe(purpose);
  });

  it("refuses an upload when the published field was reworded as a health document after the setting was saved, so no file is written", async () => {
    await enabledField();
    db.versions.length = 0;
    db.versions.push(...formVersions({ ...releaseField, label: "Proof of insurance" }));
    await expect(submit()).rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    db.versions.length = 0;
    db.versions.push(...formVersions({ ...releaseField, sensitive: true }));
    await expect(submit()).rejects.toMatchObject({ code: "PURPOSE_PROTECTED" });
    db.versions.length = 0;
    await expect(submit()).rejects.toMatchObject({ code: "FIELD_NOT_FOUND" });
    expect(storedFiles()).toHaveLength(0);
    expect(db.uploads).toHaveLength(0);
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

  it("audits who may open, which types and what size, before and after a change", async () => {
    await enabledField();
    expect(db.audits.at(-1)).toMatchObject({ metadata: { before: null, after: { enabled: true, purpose: "SIGNED_FORM", authorizedRoles: ["REGISTRATION_MANAGER"], allowedTypes: ["application/pdf", "image/png"], maxBytes: 1024 } } });
    await saveFormUploadFieldSetting({ ...goodSetting, authorizedRoles: ["EVENT_ADMIN"], allowedTypes: ["application/pdf"], maxBytes: 2048, eventId: "event_1", registrationFormId: "form_1", enabled: true }, "user_staff");
    expect(db.audits.at(-1)).toMatchObject({ metadata: {
      before: { enabled: true, purpose: "SIGNED_FORM", authorizedRoles: ["REGISTRATION_MANAGER"], allowedTypes: ["application/pdf", "image/png"], maxBytes: 1024 },
      after: { enabled: true, purpose: "SIGNED_FORM", authorizedRoles: ["EVENT_ADMIN"], allowedTypes: ["application/pdf"], maxBytes: 2048 },
    } });
  });

  it("tells staff to reword the question when its wording blocks uploads", async () => {
    db.versions.length = 0;
    db.versions.push(...formVersions({ ...releaseField, helpText: "A copy of the vaccination card." }));
    await expect(enabledField()).rejects.toThrow(/label, help text or section title reads as health-related.*Reword it/);
    expect(db.settings).toHaveLength(0);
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

describe("a row that cannot be saved", () => {
  it("deletes the file it already wrote and rethrows", async () => {
    await enabledField();
    db.failCreate = true;
    await expect(submit()).rejects.toThrow("synthetic row save failure");
    expect(storedFiles()).toHaveLength(0);
    expect(db.uploads).toHaveLength(0);
  });
});

describe("retention year", () => {
  it("expires at the start of the next year in the event's time zone", () => {
    const { retentionYear, expiresAt } = formUploadRetention(new Date("2027-06-14T15:00:00Z"), "America/Chicago");
    expect(retentionYear).toBe(2027);
    expect(expiresAt.toISOString()).toBe("2028-01-01T06:00:00.000Z");
  });

  it("uses the event's local year, not the UTC one", () => {
    expect(formUploadRetention(new Date("2028-01-01T03:00:00Z"), "America/Chicago").retentionYear).toBe(2027);
  });

  it("uses the year the event ENDS in: an event running over New Year is kept through the new year", async () => {
    expect(formUploadRetention(new Date("2028-01-02T17:00:00Z"), "America/Chicago").retentionYear).toBe(2028);
    db.event.startsAt = new Date("2027-12-30T15:00:00Z");
    db.event.endsAt = new Date("2028-01-02T17:00:00Z");
    await enabledField();
    await submit();
    expect(db.uploads[0]).toMatchObject({ retentionYear: 2028 });
    expect((db.uploads[0]!.expiresAt as Date).toISOString()).toBe("2029-01-01T06:00:00.000Z");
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

  it("throws an ordinary error (a logged 500, not a quiet refusal) when production has no signing secret", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ATTENDEE_PASS_SIGNING_SECRET", "");
    try {
      let thrown: unknown;
      try {
        createFormUploadAccessToken({ uploadId: "u", userId: "p", now });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(FormUploadError);
    } finally {
      vi.unstubAllEnvs();
    }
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
  const afterYear = new Date("2028-01-02T00:00:00Z");

  it("deletes expired files and rows, keeps held ones, and audits each deletion", async () => {
    await enabledField();
    await submit();
    await submit();
    db.uploads[1]!.heldAt = new Date("2027-12-01T00:00:00Z");
    expect(storedFiles()).toHaveLength(2);
    expect(await deleteExpiredFormUploads(new Date("2027-12-31T23:00:00Z"))).toEqual({ deleted: 0, remaining: 0 });
    expect(await deleteExpiredFormUploads(afterYear)).toEqual({ deleted: 1, remaining: 0 });
    expect(db.uploads.map((row) => row.id)).toEqual(["upload_2"]);
    expect(storedFiles()).toHaveLength(1);
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_EXPIRED_DELETED", entityId: "upload_1", metadata: { retentionYear: 2027 } });
  });

  it("works the date out from the event's current dates: a rescheduled event moves its files' deletion with it", async () => {
    await enabledField();
    await submit();
    // The stored expiresAt says the end of 2027, but the event now ends in 2028: nothing is deleted at the start of 2028.
    db.event.endsAt = new Date("2028-03-10T17:00:00Z");
    expect(await deleteExpiredFormUploads(afterYear)).toEqual({ deleted: 0, remaining: 0 });
    expect(db.uploads).toHaveLength(1);
    expect(storedFiles()).toHaveLength(1);
    // Moved earlier (a 2026 event): the file is due now even though the stored date is later.
    db.event.endsAt = new Date("2026-06-14T17:00:00Z");
    expect(await deleteExpiredFormUploads(new Date("2027-01-02T00:00:00Z"))).toEqual({ deleted: 1, remaining: 0 });
    expect(db.uploads).toHaveLength(0);
    expect(storedFiles()).toHaveLength(0);
  });

  it("leaves an event that has not ended alone and counts a file it could not delete as remaining", async () => {
    await enabledField();
    await submit();
    expect(await deleteExpiredFormUploads(new Date("2027-06-01T00:00:00Z"))).toEqual({ deleted: 0, remaining: 0 });
    db.uploads[0]!.storageKey = "form-uploads/event_1";
    expect(await deleteExpiredFormUploads(afterYear)).toEqual({ deleted: 0, remaining: 1 });
    expect(db.uploads).toHaveLength(1);
  });
});

describe("retention holds", () => {
  const eventAdmin: FormUploadActor = { userId: "user_admin_role", eventRole: "EVENT_ADMIN" };
  const afterYear = new Date("2028-01-02T00:00:00Z");

  it("lets only a system administrator or the Event Admin place or release a hold", () => {
    expect(mayManageFormUploadHolds(admin)).toBe(true);
    expect(mayManageFormUploadHolds(eventAdmin)).toBe(true);
    for (const actor of [registrar, checkIn, { userId: "x", eventRole: null }]) expect(mayManageFormUploadHolds(actor)).toBe(false);
  });

  it("refuses and audits a person without permission, and changes nothing", async () => {
    await enabledField();
    await submit();
    await expect(placeFormUploadHold({ eventId: "event_1", uploadId: "upload_1", actor: registrar })).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    expect(db.uploads[0]!.heldAt).toBeNull();
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_HOLD_DENIED", actorUserId: "user_reg" });
  });

  it("places a hold that keeps the file past its year, audits it with ids only, and releasing lets the sweep delete it", async () => {
    await enabledField();
    await submit();
    expect(await placeFormUploadHold({ eventId: "event_1", uploadId: "upload_1", actor: eventAdmin, now: new Date("2027-07-01T00:00:00Z") })).toEqual({ held: true, changed: true });
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_HOLD_PLACED", actorUserId: "user_admin_role", entityId: "upload_1" });
    expect(JSON.stringify(db.audits.at(-1))).not.toContain("storageKey");
    expect(await placeFormUploadHold({ eventId: "event_1", uploadId: "upload_1", actor: admin })).toEqual({ held: true, changed: false });
    expect(await deleteExpiredFormUploads(afterYear)).toEqual({ deleted: 0, remaining: 0 });
    expect(db.uploads).toHaveLength(1);
    expect(await releaseFormUploadHold({ eventId: "event_1", uploadId: "upload_1", actor: admin })).toEqual({ held: false, changed: true });
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_HOLD_RELEASED" });
    expect(await deleteExpiredFormUploads(afterYear)).toEqual({ deleted: 1, remaining: 0 });
  });

  it("finds nothing for another event's upload", async () => {
    await enabledField();
    await submit();
    await expect(placeFormUploadHold({ eventId: "event_2", uploadId: "upload_1", actor: admin })).rejects.toMatchObject({ code: "UPLOAD_NOT_FOUND" });
  });
});

describe("files of each person (#2361)", () => {
  const access = { registrationId: "reg_1", eventId: "event_1" };
  const now = new Date("2027-05-01T12:00:00Z");
  const attendee = (id: string, personId: string, firstName: string, registrationId = "reg_1") => ({
    id, personId, registrationId, eventId: "event_1", profileSnapshot: { firstName, lastName: "Sample" }, person: { firstName, lastName: "Sample" },
  });
  const addFor = (attendeeId?: string) =>
    addRegistrantUpload(access, { fieldKey: "signed_release", attendeeId, bytes: pdf, claimedType: "application/pdf", fileName: "release.pdf" }, now);
  async function perPersonField() {
    db.versions.length = 0;
    db.versions.push(...formVersions({ ...releaseField, scope: "ATTENDEE" }));
    db.currentAttendees.push(attendee("att_1", "person_1", "Avery"), attendee("att_2", "person_2", "Jordan"), attendee("att_x", "person_9", "Robin", "reg_other"));
    await enabledField();
  }
  const listed = async () => (await getRegistrantUploadFields(access, now)).map((field) => [field.personName, field.canAdd, field.files.length]);

  it("asks each person and keeps three files for each of them", async () => {
    await perPersonField();
    expect(await listed()).toEqual([["Avery Sample", true, 0], ["Jordan Sample", true, 0]]);
    for (let index = 0; index < 3; index += 1) await addFor("att_1");
    await expect(addFor("att_1")).rejects.toMatchObject({ code: "TOO_MANY_FILES" });
    await addFor("att_2");
    expect(await listed()).toEqual([["Avery Sample", true, 3], ["Jordan Sample", true, 1]]);
    expect(db.uploads[0]).toMatchObject({ attendeeId: "att_1", attendeePersonId: "person_1" });
    expect(db.audits.find((entry) => entry.action === "FORM_UPLOAD_ADDED")).toMatchObject({ metadata: { attendeeId: "att_1" } });
    const staff = await listRegistrationFormUploads({ eventId: "event_1", registrationId: "reg_1", actor: registrar });
    expect(staff.files.map((file) => file.personName)).toEqual(["Avery Sample", "Avery Sample", "Avery Sample", "Jordan Sample"]);
  });

  it.each([["another registration's attendee", "att_x"], ["an unknown id", "att_nope"], ["no person", undefined]])("refuses %s and stores nothing", async (_label, attendeeId) => {
    await perPersonField();
    await expect(addFor(attendeeId)).rejects.toMatchObject({ code: "ATTENDEE_NOT_FOUND" });
    expect(db.uploads).toHaveLength(0);
    expect(storedFiles()).toHaveLength(0);
  });

  it("refuses a person on a question asked once", async () => {
    db.currentAttendees.push(attendee("att_1", "person_1", "Avery"));
    await enabledField();
    await expect(addFor("att_1")).rejects.toMatchObject({ code: "ATTENDEE_NOT_FOUND" });
    expect(db.uploads).toHaveLength(0);
  });

  it("never hands a file to a substitute, and keeps a removed person's file", async () => {
    await perPersonField();
    await addFor("att_1");
    await addFor("att_2");
    db.currentAttendees[0] = attendee("att_1", "person_3", "Casey");
    db.currentAttendees.splice(1, 1);
    db.formerPeople.push(
      { id: "person_1", firstName: "Avery", lastName: "Sample", anonymizedAt: null },
      { id: "person_2", firstName: "Anonymized", lastName: "Person", anonymizedAt: new Date("2027-04-01T00:00:00Z") },
    );
    expect(await listed()).toEqual([["Casey Sample", true, 0], ["Someone no longer on this registration", false, 2]]);
    const staff = await listRegistrationFormUploads({ eventId: "event_1", registrationId: "reg_1", actor: registrar });
    expect(staff.files.map((file) => file.personName)).toEqual(["Avery Sample (no longer on this registration)", "Anonymized person (no longer on this registration)"]);
    expect(storedFiles()).toHaveLength(2);
  });

  it("stops at 100 MB for the registration, across people", async () => {
    await perPersonField();
    await addFor("att_1");
    db.uploads[0]!.byteSize = 100 * 1024 * 1024 - pdf.byteLength;
    await addFor("att_2");
    await expect(addFor("att_2")).rejects.toMatchObject({ code: "REGISTRATION_STORAGE_FULL" });
    expect(db.uploads).toHaveLength(2);
    expect(storedFiles()).toHaveLength(2);
  });

  it("never deletes another person's file when someone is anonymized", async () => {
    await perPersonField();
    await addFor("att_2");
    const who = (id: string, anonymizedAt: Date | null) => ({ id, anonymizedAt });
    const anonymized = who("person_1", new Date("2027-04-01T00:00:00Z"));
    // Only person_1 is on the registration now, and no history says anyone else was: the file itself still does.
    db.registrations.push({ id: "reg_1", accountHolderPerson: anonymized, attendees: [{ person: anonymized }] });
    db.formerPeople.push(who("person_2", null));
    db.currentAttendees.length = 0;
    expect(await countFormUploadsForPerson("person_1")).toMatchObject({ toDelete: 0, onSharedRegistrations: 1 });
    expect(await removeFormUploadsForPerson("person_1", "user_admin")).toMatchObject({ deleted: 0, onSharedRegistrations: 1 });
    expect(await deleteExpiredFormUploads(now)).toEqual({ deleted: 0, remaining: 0 });
    expect(db.uploads).toHaveLength(1);
  });
});

describe("registrant uploads from a private link (#151)", () => {
  const access = { registrationId: "reg_1", eventId: "event_1" };
  const now = new Date("2027-05-01T12:00:00Z");
  const add = () => addRegistrantUpload(access, { fieldKey: "signed_release", bytes: pdf, claimedType: "application/pdf", fileName: "release.pdf" }, now);

  it("offers nothing until a file question is turned on", async () => {
    expect(await getRegistrantUploadFields(access, now)).toEqual([]);
    await expect(add()).rejects.toMatchObject({ code: "UPLOADS_OFF" });
    expect(storedFiles()).toHaveLength(0);
  });

  it("adds, lists without storage details, and removes a file", async () => {
    await enabledField();
    const fields = await add();
    expect(fields[0]!.files).toEqual([{ id: "upload_1", fileName: "release.pdf", byteSize: pdf.byteLength }]);
    expect(JSON.stringify(fields)).not.toContain(String(db.uploads[0]!.storageKey));
    expect((await removeRegistrantUpload(access, "upload_1", now))[0]!.files).toEqual([]);
    expect(storedFiles()).toHaveLength(0);
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_REMOVED_BY_REGISTRANT" });
  });

  it("keeps a held file", async () => {
    await enabledField();
    await add();
    await placeFormUploadHold({ eventId: "event_1", uploadId: "upload_1", actor: admin });
    await expect(removeRegistrantUpload(access, "upload_1", now)).rejects.toMatchObject({ code: "UPLOAD_KEPT" });
    expect(storedFiles()).toHaveLength(1);
  });

  it("does not remove another registration's file", async () => {
    await enabledField();
    await add();
    db.uploads[0]!.registrationId = "reg_other";
    await expect(removeRegistrantUpload(access, "upload_1", now)).rejects.toMatchObject({ code: "UPLOAD_NOT_FOUND" });
    expect(db.uploads).toHaveLength(1);
  });

  it("stops at the file limit and writes nothing more", async () => {
    await enabledField();
    await add();
    await add();
    await add();
    await expect(add()).rejects.toMatchObject({ code: "TOO_MANY_FILES" });
    expect(storedFiles()).toHaveLength(3);
  });

  it.each([["a cancelled registration", () => { db.registration!.status = "CANCELLED"; }], ["a club registration", () => { db.registration!.clubRegistration = { id: "club" }; }], ["a staff-entered registration", () => { db.registration!.publicFormSubmission = null; }]])(
    "offers nothing on %s",
    async (_name, change) => {
      await enabledField();
      change();
      expect(await getRegistrantUploadFields(access, now)).toEqual([]);
    },
  );

  it("offers nothing after the year the event ends in", async () => {
    await enabledField();
    expect(await getRegistrantUploadFields(access, new Date("2028-02-01T00:00:00Z"))).toEqual([]);
  });

  it.each([
    ["uploads are turned off", () => { db.settings[0]!.enabled = false; }],
    ["the question left the form", () => { db.versions.length = 0; db.versions.push(...formVersions({ ...releaseField, key: "another_file" })); }],
    ["the wording now reads as health-related", () => { db.versions.length = 0; db.versions.push(...formVersions({ ...releaseField, label: "Proof of insurance" })); }],
  ])("still lists and removes existing files, but adds none, when %s", async (_name, change) => {
    await enabledField();
    await add();
    change();
    const fields = await getRegistrantUploadFields(access, now);
    expect(fields).toMatchObject([{ fieldKey: "signed_release", label: "Signed release form", canAdd: false, files: [{ id: "upload_1" }] }]);
    await expect(add()).rejects.toMatchObject({ code: "UPLOADS_OFF" });
    expect(await removeRegistrantUpload(access, "upload_1", now)).toEqual([]);
    expect(storedFiles()).toHaveLength(0);
  });

  it("names the same questions on the public form as the private page takes files for", async () => {
    await enabledField();
    const openOnPage = async () => (await getRegistrantUploadFields(access, now)).filter((field) => field.canAdd).map((field) => field.fieldKey);
    expect(await listEnabledUploadFieldKeys("event_1", "form_1")).toEqual(["signed_release"]);
    expect(await openOnPage()).toEqual(["signed_release"]);
    for (const patch of [{ label: "Proof of insurance" }, { helpText: "Your immunization record" }, { sensitive: true }, { type: "TEXT" }]) {
      db.versions.length = 0;
      db.versions.push(...formVersions({ ...releaseField, ...patch }));
      expect(await listEnabledUploadFieldKeys("event_1", "form_1"), JSON.stringify(patch)).toEqual([]);
      expect(await openOnPage(), JSON.stringify(patch)).toEqual([]);
    }
  });

  it("accepts files only for a file question", async () => {
    db.versions.length = 0;
    db.versions.push(...formVersions({ ...releaseField, type: "TEXT" }));
    await expect(enabledField()).rejects.toMatchObject({ code: "FIELD_NOT_FOUND" });
  });

  it("refuses a rejected scan and a failing scanner before writing anything", async () => {
    await enabledField();
    formUploadScanner.scan = async () => "REJECTED";
    await expect(add()).rejects.toMatchObject({ code: "FILE_REJECTED" });
    formUploadScanner.scan = async () => { throw new Error("synthetic scanner outage"); };
    await expect(add()).rejects.toMatchObject({ code: "SCAN_UNAVAILABLE" });
    expect(storedFiles()).toHaveLength(0);
    expect(db.uploads).toHaveLength(0);
  });

  it("shows staff only the files their role may open, and audits the listing with ids only", async () => {
    await enabledField();
    await add();
    expect((await listRegistrationFormUploads({ eventId: "event_1", registrationId: "reg_1", actor: checkIn })).files).toEqual([]);
    const listed = await listRegistrationFormUploads({ eventId: "event_1", registrationId: "reg_1", actor: registrar });
    expect(listed.files).toMatchObject([{ fileName: "release.pdf", held: false }]);
    expect(listed.canHold).toBe(false);
    expect(db.audits.at(-1)).toMatchObject({ action: "FORM_UPLOAD_LISTED" });
    expect(JSON.stringify(db.audits.at(-1))).not.toContain("release.pdf");
  });
});

describe("files of an anonymized person", () => {
  const who = (id: string, anonymized = false) => ({ id, anonymizedAt: anonymized ? new Date("2027-05-01T00:00:00Z") : null });
  const registration = (id: string, holder: ReturnType<typeof who>, ...attendees: ReturnType<typeof who>[]) =>
    ({ id, accountHolderPerson: holder, attendees: attendees.map((person) => ({ person })) });
  const beforeEventEnds = new Date("2027-06-01T00:00:00Z");

  async function uploadsOn(...registrationIds: string[]) {
    await enabledField();
    for (const [index, registrationId] of registrationIds.entries()) {
      await submit();
      db.uploads[index]!.registrationId = registrationId;
    }
  }

  /** person_1 is the one being anonymized; person_2 is someone else; person_3 is already anonymized. */
  function seed(anonymized: boolean) {
    const person = who("person_1", anonymized);
    const other = who("person_2");
    const gone = who("person_3", true);
    db.registrations.length = 0;
    db.operations.length = 0;
    db.moves.length = 0;
    db.formerPeople.length = 0;
    db.edits.length = 0;
    db.imports.length = 0;
    db.currentAttendees.length = 0;
    db.registrations.push(
      registration("reg_held_with_other", person, person, other),
      registration("reg_only", person, person),
      registration("reg_no_attendees", person),
      registration("reg_others_anonymized", gone, person, gone),
      registration("reg_attends_for_other", other, person),
      registration("reg_other", other, other),
    );
  }
  const left = () => db.uploads.map((row) => row.registrationId);
  /** A recorded operation: who was on the registration before and after it, as [attendee id, person id, first name]. */
  const operation = (registrationId: string, before: string[][], after: string[][], holders?: [string, string]) => {
    const snapshot = (rows: string[][], holder?: string) => ({
      registration: holder ? { accountHolder: { personId: holder } } : {},
      attendees: rows.map(([id, personId, firstName = "Avery"]) => ({ id, personId, profileSnapshot: { firstName, lastName: "Sample" } })),
    });
    db.operations.push({ registrationId, beforeSnapshot: snapshot(before, holders?.[0]), afterSnapshot: snapshot(after, holders?.[1]) });
  };

  it.each([
    ["someone substituted out", () => operation("reg_only", [["a1", "person_2"]], [["a1", "person_1"]])],
    ["someone removed by an amendment", () => operation("reg_only", [["a1", "person_1"], ["a2", "person_2"]], [["a1", "person_1"]])],
    ["a transfer from another contact", () => operation("reg_only", [["a1", "person_1"]], [["a1", "person_1"]], ["person_2", "person_1"])],
    ["an attendee row recorded under two names", () => operation("reg_only", [["a1", "person_1", "Avery"]], [["a1", "person_1", "Jordan"]])],
    ["a snapshot that cannot be read", () => db.operations.push({ registrationId: "reg_only", beforeSnapshot: {}, afterSnapshot: {} })],
    ["a staff contact edit", () => db.edits.push({ entityType: "Registration", entityId: "reg_only", action: "REGISTRATION_UPDATED" })],
    ["a contact edit from the private link", () => db.edits.push({ entityType: "Registration", entityId: "reg_only", action: "PUBLIC_REGISTRATION_CONTACT_UPDATED" })],
    ["a contact edit from an attendee account", () => db.edits.push({ entityType: "Registration", entityId: "reg_only", action: "ATTENDEE_ACCOUNT_REGISTRATION_CONTACT_UPDATED" })],
    ["an import update", () => db.imports.push({ status: "UPDATED", committedEntityId: "reg_only" })],
    ["an attendee renamed since the last snapshot", () => {
      operation("reg_only", [["a1", "person_1"]], [["a1", "person_1"]]);
      db.currentAttendees.push({ id: "a1", registrationId: "reg_only", profileSnapshot: { firstName: "Jordan", lastName: "Sample" } });
    }],
    ["a member moved away by a club transfer", () => db.moves.push({ status: "APPROVED", fromRegistrationId: "reg_only", transfer: { personId: "person_2" } })],
  ])("deletes nothing automatically on a registration with %s", async (_label, history) => {
    seed(true);
    db.formerPeople.push(who("person_2"));
    history();
    await uploadsOn("reg_only");
    expect(await countFormUploadsForPerson("person_1")).toMatchObject({ toDelete: 0, onSharedRegistrations: 1, registrationsToCheck: [{ registrationId: "reg_only" }] });
    expect(await removeFormUploadsForPerson("person_1", "user_admin")).toMatchObject({ deleted: 0, onSharedRegistrations: 1 });
    expect(await deleteExpiredFormUploads(beforeEventEnds)).toEqual({ deleted: 0, remaining: 0 });
    expect(db.uploads).toHaveLength(1);
  });

  it("still deletes where the history shows only this person and anonymized people", async () => {
    seed(true);
    db.formerPeople.push(who("person_3", true));
    operation("reg_only", [["a1", "person_1"], ["a2", "person_3"]], [["a1", "person_1"]]);
    await uploadsOn("reg_only");
    expect(await removeFormUploadsForPerson("person_1", "user_admin")).toMatchObject({ deleted: 1, onSharedRegistrations: 0 });
  });

  it("lists a registration the person was substituted out of, to check by hand", async () => {
    seed(true);
    operation("reg_other", [["a1", "person_1"]], [["a1", "person_2"]]);
    await uploadsOn("reg_other");
    expect(await countFormUploadsForPerson("person_1")).toMatchObject({
      toDelete: 0, onSharedRegistrations: 1, registrationsToCheck: [{ registrationId: "reg_other" }],
    });
    expect(await countFormUploadsOnRegistrationsOf(["person_1"])).toBe(1);
  });

  it("deletes only where nobody else is on the registration, counts the shared and held ones, and audits ids and counts", async () => {
    seed(true);
    await uploadsOn("reg_held_with_other", "reg_only", "reg_no_attendees", "reg_others_anonymized", "reg_attends_for_other", "reg_other", "reg_only");
    db.uploads[6]!.heldAt = new Date("2027-05-02T00:00:00Z");
    expect(await countFormUploadsForPerson("person_1")).toMatchObject({ toDelete: 3, keptOnHold: 1, onSharedRegistrations: 2 });
    expect(await removeFormUploadsForPerson("person_1", "user_admin")).toEqual({ deleted: 3, keptOnHold: 1, failed: 0, onSharedRegistrations: 2 });
    expect(left()).toEqual(["reg_held_with_other", "reg_attends_for_other", "reg_other", "reg_only"]);
    expect(db.audits.filter((row) => row.action === "FORM_UPLOAD_ANONYMIZED_DELETED")).toHaveLength(3);
    expect(db.audits.at(-1)).toMatchObject({
      action: "PERSON_ANONYMIZED_FILES_REMOVED",
      actorUserId: "user_admin",
      metadata: { personId: "person_1", deleted: 3, keptOnHold: 1, failed: 0, onSharedRegistrations: 2 },
    });
    expect(String(db.audits.at(-1)!.summary)).toContain("2 on shared registrations, check by hand");
    expect(JSON.stringify(db.audits.at(-1))).not.toContain("passwd");
    // The sweep keeps leaving the shared ones alone, including files added later.
    await submit();
    db.uploads.at(-1)!.registrationId = "reg_held_with_other";
    expect(await deleteExpiredFormUploads(beforeEventEnds)).toEqual({ deleted: 0, remaining: 0 });
    expect(db.uploads).toHaveLength(5);
  });

  it("counts the preview before the person is anonymized as it will be afterwards", async () => {
    seed(false);
    await uploadsOn("reg_only", "reg_held_with_other");
    expect(await countFormUploadsForPerson("person_1")).toMatchObject({ toDelete: 1, keptOnHold: 0, onSharedRegistrations: 1 });
  });

  it("treats a second record of the same human as someone else until it is anonymized too", async () => {
    const record = who("person_1", true);
    db.registrations.push(registration("reg_two_records", record, who("person_merged")), registration("reg_merged_only", who("person_merged")));
    await uploadsOn("reg_two_records", "reg_merged_only");
    expect(await removeFormUploadsForPerson("person_1", "user_admin")).toEqual({ deleted: 0, keptOnHold: 0, failed: 0, onSharedRegistrations: 1 });
    expect(await countFormUploadsOnRegistrationsOf(["person_merged"])).toBe(2);
    expect(await deleteExpiredFormUploads(beforeEventEnds)).toEqual({ deleted: 0, remaining: 0 });
    db.registrations.length = 0;
    db.operations.length = 0;
    db.moves.length = 0;
    db.formerPeople.length = 0;
    db.edits.length = 0;
    db.imports.length = 0;
    db.currentAttendees.length = 0;
    db.registrations.push(registration("reg_two_records", record, who("person_merged", true)));
    expect(await deleteExpiredFormUploads(beforeEventEnds)).toEqual({ deleted: 1, remaining: 0 });
    expect(left()).toEqual(["reg_merged_only"]);
  });

  it("keeps a file whose hold is placed while the run is going", async () => {
    seed(true);
    await uploadsOn("reg_only", "reg_only");
    db.beforeLock = (id) => {
      if (id === "upload_2") db.uploads.find((row) => row.id === id)!.heldAt = new Date("2027-05-02T00:00:00Z");
    };
    expect(await removeFormUploadsForPerson("person_1", "user_admin")).toEqual({ deleted: 1, keptOnHold: 1, failed: 0, onSharedRegistrations: 0 });
    expect(db.uploads.map((row) => row.id)).toEqual(["upload_2"]);
    expect(storedFiles()).toHaveLength(1);
  });

  it("gives the anonymized pass and the retention pass a limit each", async () => {
    seed(true);
    await uploadsOn("reg_only", "reg_only", "reg_other", "reg_other");
    expect(await deleteExpiredFormUploads(new Date("2029-01-01T00:00:00Z"), 1)).toEqual({ deleted: 2, remaining: 0 });
  });

  it("writes no counts entry for a person with no files", async () => {
    seed(true);
    expect(await removeFormUploadsForPerson("person_1", "user_admin")).toEqual({ deleted: 0, keptOnHold: 0, failed: 0, onSharedRegistrations: 0 });
    expect(db.audits).toHaveLength(0);
  });

  it("keeps the row of a file it could not delete, and the sweep deletes it later without waiting for the retention year", async () => {
    seed(true);
    await uploadsOn("reg_only");
    const storageKey = db.uploads[0]!.storageKey;
    db.uploads[0]!.storageKey = "form-uploads/event_1";
    expect(await removeFormUploadsForPerson("person_1", "user_admin")).toEqual({ deleted: 0, keptOnHold: 0, failed: 1, onSharedRegistrations: 0 });
    expect(db.uploads).toHaveLength(1);
    expect(await deleteExpiredFormUploads(beforeEventEnds)).toEqual({ deleted: 0, remaining: 1 });
    db.uploads[0]!.storageKey = storageKey;
    expect(await deleteExpiredFormUploads(beforeEventEnds)).toEqual({ deleted: 1, remaining: 0 });
    expect(db.uploads).toHaveLength(0);
    expect(storedFiles()).toHaveLength(0);
  });

  it("is swept once a hold is released, and nothing is swept for a person who is not anonymized", async () => {
    seed(false);
    await uploadsOn("reg_only");
    expect(await deleteExpiredFormUploads(beforeEventEnds)).toEqual({ deleted: 0, remaining: 0 });
    seed(true);
    db.uploads[0]!.heldAt = new Date("2027-05-02T00:00:00Z");
    expect(await deleteExpiredFormUploads(beforeEventEnds)).toEqual({ deleted: 0, remaining: 0 });
    await releaseFormUploadHold({ eventId: "event_1", uploadId: "upload_1", actor: admin });
    expect(await deleteExpiredFormUploads(beforeEventEnds)).toEqual({ deleted: 1, remaining: 0 });
  });
});

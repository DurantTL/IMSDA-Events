import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  clubFormUpload: { aggregate: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
  person: { findMany: vi.fn() },
  healthSnapshotHold: { count: vi.fn() },
  $executeRaw: vi.fn(),
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
  clubFormLink: { findUnique: vi.fn() },
}));
const audit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: audit }));

import { checkClubFormDraft, blankClubFormSpec, NO_PROTECTION_HISTORY } from "@/modules/club-forms/builder-domain";
import { sanitizeClubFormAnswers, type ClubFormsViewer } from "@/modules/club-forms/domain";
import { acceptedFileFields, clubFormTakesFiles } from "@/modules/club-forms/file-rules";
import { issueClubFormFileAccess, removeClubFormFilesForPerson, stageClubFormFiles, viewerCanSeeClubFormFiles } from "@/modules/club-forms/files";
import { readClubFormFilesRequest } from "@/modules/club-forms/file-request";
import { clubFormLinkTakesFiles } from "@/modules/club-forms/links";
import { CLUB_FORM_UPLOADS_AT_ONCE, takeClubFormUploadSlot } from "@/modules/club-forms/upload-slots";
import { exportColumnsAcrossVersions } from "@/modules/club-forms/versions";

/** Files on conference club forms (#2361): where they may be asked, what is accepted, and who may open them. */

const ORG = "org_1";
const director: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: ORG, actor: { kind: "ATTENDEE", accountId: "acct_1" } };
const acting: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: ORG, actor: { kind: "STAFF_ACTING", userId: "u1", actAsId: "a1" } };
const staff = (systemAdmin: boolean): ClubFormsViewer => ({ kind: "STAFF", userId: "u2", systemAdmin, clubsAdministrator: !systemAdmin, sensitiveAnswers: true });

function spec(label: string, extra: Record<string, unknown> = {}) {
  const base = blankClubFormSpec("Travel paperwork");
  base.definition.sections[0]!.fields.push({ id: "field_file", key: "signed_form", label, helpText: "", type: "FILE", scope: "REGISTRATION", required: false, options: [] });
  return { ...base, ...extra };
}
const check = (draft: unknown, templateKey = "travel_paperwork", fillMode?: string) => checkClubFormDraft(draft, NO_PROTECTION_HISTORY, { templateKey, fillMode });

const PDF = new TextEncoder().encode("%PDF-1.4\nsynthetic\n");
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "club-form-files-"));
  process.env.ASSET_STORAGE_DIR = dir;
});
afterAll(async () => {
  delete process.env.ASSET_STORAGE_DIR;
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  vi.clearAllMocks();
  db.clubFormUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 0 } });
});

const stored = () => readdir(path.join(dir, "club-form-uploads", ORG)).catch(() => []);
const stage = (files: Array<Partial<{ fieldKey: string; bytes: Uint8Array; claimedType: string }>>) => stageClubFormFiles({
  organizationId: ORG,
  accepted: new Map([["signed_form", {}]]),
  files: files.map((file) => ({ fieldKey: "signed_form", bytes: PDF, claimedType: "application/pdf", fileName: "form.pdf", ...file })),
});

describe("the builder", () => {
  it("offers a file question on an ordinary form", () => {
    expect(check(spec("Signed travel letter")).ok).toBe(true);
  });

  it("refuses health wording, the sensitive flag, outing slips, open applications and passenger lists", () => {
    expect(check(spec("Insurance card")).ok).toBe(false);
    expect(check(spec("Upload the document", { sectionNotes: { section_main: ["Attach your immunization record."] } })).ok).toBe(false);
    expect(check(spec("Signed letter", { sensitiveFieldKeys: ["signed_form"] })).ok).toBe(false);
    expect(check(spec("Signed letter"), "off_premises_permission_slip").ok).toBe(false);
    expect(check(spec("Signed letter"), "travel_paperwork", "OPEN_APPLICATION").ok).toBe(false);
    expect(check(spec("Signed letter", { printLayout: "PASSENGER_LIST" })).ok).toBe(false);
  });

  it("never takes files for the outing slip or an open application, and rechecks wording when filling", () => {
    expect(clubFormTakesFiles({ key: "off_premises_permission_slip" })).toBe(false);
    expect(clubFormTakesFiles({ key: "x", fillMode: "OPEN_APPLICATION" })).toBe(false);
    const draft = spec("Medical release");
    expect(acceptedFileFields({ name: draft.name, sectionNotes: {}, sensitiveFieldKeys: [] }, draft.definition).size).toBe(0);
  });

  it("stores no answer and no export column for a file question", () => {
    const draft = spec("Signed letter");
    expect(sanitizeClubFormAnswers(draft.definition, { signed_form: "sneaked" })).toEqual({});
    const columns = exportColumnsAcrossVersions([{ ...draft, version: 1 } as never], new Set());
    expect(columns.map((column) => column.key)).toEqual(["full_name"]);
  });
});

describe("accepting files", () => {
  it("checks the type from the bytes and writes nothing when any file is refused", async () => {
    await expect(stage([{}, { bytes: new TextEncoder().encode("<svg/>"), claimedType: "image/png" }])).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(stage([{ bytes: new Uint8Array(10 * 1024 * 1024 + 1) }])).rejects.toThrow("10 MB");
    await expect(stage([{ fieldKey: "other" }])).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await expect(stage([{}, {}, {}, {}])).rejects.toThrow("up to 3 files");
    db.clubFormUpload.aggregate.mockResolvedValue({ _sum: { byteSize: 100 * 1024 * 1024 } });
    await expect(stage([{}])).rejects.toThrow("100 MB");
    expect(await stored()).toEqual([]);
  });

  it("writes an accepted file under a generated name", async () => {
    const [file] = await stage([{}]);
    expect(file!.storageKey).toMatch(/^club-form-uploads\/org_1\/.+\.pdf$/);
    expect(await stored()).toHaveLength(1);
  });
});

describe("who sees the files", () => {
  it("is the club's director or deputy and system administrators only", async () => {
    await expect(viewerCanSeeClubFormFiles(director, ORG)).resolves.toBe(true);
    await expect(viewerCanSeeClubFormFiles(director, "org_2")).resolves.toBe(false);
    await expect(viewerCanSeeClubFormFiles(staff(true), ORG)).resolves.toBe(true);
    await expect(viewerCanSeeClubFormFiles(staff(false), ORG)).resolves.toBe(false);
    await expect(viewerCanSeeClubFormFiles({ kind: "AREA_COORDINATOR", actor: { kind: "ATTENDEE", accountId: "a" } }, ORG)).resolves.toBe(false);
    await expect(viewerCanSeeClubFormFiles({ kind: "TLT_DIRECTOR", accountId: "a" }, ORG)).resolves.toBe(false);
    db.user.findUnique.mockResolvedValue({ globalRole: null });
    await expect(viewerCanSeeClubFormFiles(acting, ORG)).resolves.toBe(false);
    db.user.findUnique.mockResolvedValue({ globalRole: "SYSTEM_ADMIN" });
    await expect(viewerCanSeeClubFormFiles(acting, ORG)).resolves.toBe(true);
  });

  it("gives an audited link to the director and refuses an Event Admin, with no file name in the audit", async () => {
    db.clubFormUpload.findFirst.mockResolvedValue({ id: "f1", organizationId: ORG, submissionId: "s1", displayName: "secret-name.pdf", contentType: "application/pdf", storageKey: "club-form-uploads/org_1/x.pdf", byteSize: 3 });
    await expect(issueClubFormFileAccess(director, "f1")).resolves.toMatchObject({ token: expect.any(String) });
    await expect(issueClubFormFileAccess(staff(false), "f1")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(audit.mock.calls.map(([entry]) => entry.action)).toEqual(["CLUB_FORM_FILE_ACCESS_GRANTED", "CLUB_FORM_FILE_ACCESS_DENIED"]);
    expect(JSON.stringify(audit.mock.calls)).not.toContain("secret-name");
    expect(JSON.stringify(audit.mock.calls)).not.toContain("club-form-uploads");
  });
});

describe("the private link reads who fills the form in", () => {
  // The mock returns only the template fields the query selects, as the database would.
  const linkFor = (key: string, fillMode: string) => async (args: { select: { template: { select: Record<string, boolean> } } }) => {
    const draft = spec("Signed letter");
    const row: Record<string, unknown> = {
      id: "t1", key, name: draft.name, description: "", version: 1, definition: draft.definition, sectionNotes: {}, sensitiveFieldKeys: [],
      birthDateFieldKeys: [], staffOnlyFieldKeys: [], hiddenFieldKeys: [], printLayout: "STANDARD", enabled: true, customizedAt: new Date(), fillMode,
    };
    return {
      id: "l1", status: "OPEN", expiresAt: new Date(Date.now() + 60_000), outingId: null, organization: { name: "Club", isActive: true, type: "CLUB", clubKind: null },
      template: Object.fromEntries(Object.keys(args.select.template.select).map((name) => [name, row[name]])),
    };
  };

  it("follows the stored choice over the form's starting one, both ways", async () => {
    db.clubFormLink.findUnique.mockImplementation(linkFor("travel_paperwork", "OPEN_APPLICATION"));
    await expect(clubFormLinkTakesFiles("t".repeat(40))).resolves.toBe(false);
    db.clubFormLink.findUnique.mockImplementation(linkFor("club_tlt_application", "CLUB"));
    await expect(clubFormLinkTakesFiles("t".repeat(40))).resolves.toBe(true);
  });
});

describe("health wording around the question", () => {
  it("includes the form's description and its information blocks", () => {
    expect(check(spec("Signed letter", { description: "Send your medical release here." })).ok).toBe(false);
    const draft = spec("Signed letter");
    draft.definition.sections[0]!.fields.push({ id: "field_info", key: "about", label: "Before you start", helpText: "Attach your immunization record.", type: "INFORMATION", scope: "REGISTRATION", required: false, options: [] });
    expect(acceptedFileFields({ name: draft.name, sectionNotes: {}, sensitiveFieldKeys: [] }, draft.definition).size).toBe(0);
  });
});

describe("receiving uploads", () => {
  it("takes one at a time per link and a few in all", () => {
    const first = takeClubFormUploadSlot("link-1")!;
    expect(takeClubFormUploadSlot("link-1")).toBeNull();
    const others = Array.from({ length: CLUB_FORM_UPLOADS_AT_ONCE - 1 }, (_, index) => takeClubFormUploadSlot(`other-${index}`)!);
    expect(takeClubFormUploadSlot("one-more")).toBeNull();
    first();
    const again = takeClubFormUploadSlot("link-1")!;
    for (const release of [again, ...others]) release();
  });

  it("reads the files, and refuses an oversized body or answers part", async () => {
    const send = (payload: string, size = 3) => {
      const body = new FormData();
      body.set("payload", payload);
      body.set("file:signed_form", new File([new Uint8Array(size)], "a.pdf", { type: "application/pdf" }));
      return readClubFormFilesRequest(new Request("http://localhost/x", { method: "POST", body }));
    };
    await expect(send('{"answers":{}}')).resolves.toMatchObject({ payload: { answers: {} }, files: [{ fieldKey: "signed_form", fileName: "a.pdf" }] });
    await expect(send('{}', 31 * 1024 * 1024)).rejects.toMatchObject({ code: "REQUEST_TOO_LARGE" });
    await expect(send(JSON.stringify({ padding: "x".repeat(500 * 1024) }))).rejects.toMatchObject({ code: "REQUEST_TOO_LARGE" });
  });
});

describe("anonymizing someone on a moved form", () => {
  const run = async (formNames: string | null, anonymized: string[], held: string[] = [], gone: string[] = []) => {
    db.$transaction.mockImplementation((work: (tx: typeof db) => unknown) => work(db));
    db.clubFormUpload.findMany.mockResolvedValue([{ id: "f1", organizationId: ORG, submissionId: "s1", storageKey: "club-form-uploads/org_1/gone.pdf" }]);
    db.clubFormUpload.findUnique.mockResolvedValue({ personIds: ["a", "b"], submission: { rosterMember: { personId: formNames }, rosterActionMember: null } });
    db.clubFormUpload.deleteMany.mockResolvedValue({ count: 1 });
    // The people still on file who are not anonymized.
    db.person.findMany.mockResolvedValue(["a", "b"].filter((id) => !anonymized.includes(id) && !gone.includes(id)).map((id) => ({ id })));
    db.healthSnapshotHold.count.mockImplementation(async (args: { where: { personId: string } }) => (held.includes(args.where.personId) ? 1 : 0));
    return removeClubFormFilesForPerson("a", "u1");
  };

  it("keeps the file and takes the anonymized id off when the form names someone else", async () => {
    await expect(run("b", ["a"])).resolves.toMatchObject({ deleted: 0, kept: 1 });
    expect(db.clubFormUpload.update).toHaveBeenCalledWith({ where: { id: "f1" }, data: { personIds: ["b"] } });
    expect(db.clubFormUpload.deleteMany).not.toHaveBeenCalled();
  });

  it("leaves a held person's id on it", async () => {
    await run("b", ["a"], ["a"]);
    expect(db.clubFormUpload.update).not.toHaveBeenCalled();
  });

  it("is not kept by an id whose person record is gone", async () => {
    await expect(run(null, ["a"], [], ["b"])).resolves.toMatchObject({ deleted: 1, kept: 0 });
  });

  it("never deletes while someone on it is not anonymized, and does once all are", async () => {
    await expect(run(null, ["a"])).resolves.toMatchObject({ deleted: 0, kept: 1 });
    expect(db.clubFormUpload.deleteMany).not.toHaveBeenCalled();
    await expect(run(null, ["a", "b"])).resolves.toMatchObject({ deleted: 1 });
  });
});

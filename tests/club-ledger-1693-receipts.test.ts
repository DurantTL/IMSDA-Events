import { mkdtempSync, existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Receipt uploads on the club ledger (#1693, piece 3): who may add, open and remove a receipt, what is refused, what the
 * download sends back, and what a removal does, through the real club access check, the real receipt code and a real
 * temporary storage folder. Only sign-in, directory and database lookups are mocked. Synthetic bytes only.
 */

const storageDir = mkdtempSync(join(tmpdir(), "ledger-receipts-"));
process.env.ASSET_STORAGE_DIR = storageDir;

type Line = {
  id: string; organizationId: string; kind: string; occurredOn: string; voidedAt: Date | null;
  receiptStorageKey: string | null; receiptFileName: string | null; receiptContentType: string | null;
};

const mocks = vi.hoisted(() => ({
  currentStaffActingContext: vi.fn(),
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  accountNeedsSecondStep: vi.fn(),
  rateLimit: vi.fn(),
  lines: new Map<string, Record<string, unknown>>(),
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    clubLedgerEntry: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  },
  writeAuditLog: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubLedgerRateLimit: mocks.rateLimit }));

import { DELETE, GET, POST } from "@/app/api/attendee/clubs/[organizationId]/ledger/[entryId]/receipt/route";
import { deleteExpiredClubLedgerReceipts, verifyReceiptUpload } from "@/modules/club-ledger/receipts";
import { updateClubLedgerEntry } from "@/modules/club-ledger/repository";
import { clubLedgerReceiptExpiryEnabled, clubLedgerReceiptsExpiredThroughYear, isClubLedgerReceiptExpired } from "@/modules/club-ledger/receipt-rules";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const routeParams = (organizationId = "club-1", entryId = "line-1") => ({ params: Promise.resolve({ organizationId, entryId }) });
const url = "https://events.imsda.test/api/attendee/clubs/club-1/ledger/line-1/receipt";

// A 1x1 PNG, a minimal PDF and a minimal JPEG header: generated here, not real receipts.
const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
const pdf = new Uint8Array(Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"));
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const svg = new Uint8Array(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'));

/** A multipart upload as a browser sends it, with its content length (a browser's FormData body always has one). */
async function upload(bytes: Uint8Array, type: string, name = "receipt.png", declaredLength?: number) {
  const form = new FormData();
  form.append("file", new File([bytes as BlobPart], name, { type }));
  const encoded = new Response(form);
  const body = new Uint8Array(await encoded.arrayBuffer());
  return new Request(url, {
    method: "POST",
    headers: { origin: "https://events.imsda.test", "content-type": encoded.headers.get("content-type")!, "content-length": String(declaredLength ?? body.byteLength) },
    body,
  });
}
const post = async (bytes: Uint8Array, type: string, name?: string, id = "club-1") => POST(await upload(bytes, type, name), routeParams(id));
const request = (method: string) => new Request(url, { method, headers: { origin: "https://events.imsda.test" } });

function signedInAs(role: Role | null, clubId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.listDirectedClubs.mockResolvedValue(role ? [{ organizationId: clubId, name: "Test Pathfinders", role, sponsoringChurch: null }] : []);
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
}
const signedOut = () => {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue(null);
  mocks.listDirectedClubs.mockResolvedValue([]);
};

const lineOf = (id: string) => mocks.lines.get(id) as Line | undefined;
const storedFiles = () => (existsSync(join(storageDir, "club-ledger-receipts")) ? readdirSync(join(storageDir, "club-ledger-receipts"), { recursive: true }).filter((name) => /\.(png|pdf|jpg|webp)$/.test(String(name))) : []);

beforeEach(() => {
  vi.clearAllMocks();
  rmSync(join(storageDir, "club-ledger-receipts"), { recursive: true, force: true });
  mocks.lines.clear();
  mocks.lines.set("line-1", { id: "line-1", organizationId: "club-1", kind: "EXPENSE", occurredOn: "2026-06-15", voidedAt: null, receiptStorageKey: null, receiptFileName: null, receiptContentType: null });
  mocks.lines.set("line-2", { id: "line-2", organizationId: "club-2", kind: "EXPENSE", occurredOn: "2026-06-15", voidedAt: null, receiptStorageKey: null, receiptFileName: null, receiptContentType: null });
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
  mocks.prisma.$queryRaw.mockResolvedValue([]);
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.clubLedgerEntry.findFirst.mockImplementation(async ({ where }: { where: { id: string; organizationId: string } }) => {
    const row = mocks.lines.get(where.id);
    return row && row.organizationId === where.organizationId ? { ...row } : null;
  });
  mocks.prisma.clubLedgerEntry.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
    Object.assign(mocks.lines.get(where.id)!, data);
    return {};
  });
  signedInAs("DIRECTOR");
});

afterEach(() => { vi.unstubAllEnvs(); });
afterAll(() => rmSync(storageDir, { recursive: true, force: true }));

describe("who may use receipts", () => {
  it("lets the director attach, open and remove one, and the deputy too", async () => {
    for (const role of ["DIRECTOR", "DEPUTY"] as const) {
      signedInAs(role);
      expect((await post(png, "image/png")).status).toBe(201);
      expect((await GET(request("GET"), routeParams())).status).toBe(200);
      expect((await DELETE(request("DELETE"), routeParams())).status).toBe(200);
    }
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a %s", async (role) => {
    signedInAs(role);
    expect((await post(png, "image/png")).status).toBe(403);
    expect((await GET(request("GET"), routeParams())).status).toBe(403);
    expect((await DELETE(request("DELETE"), routeParams())).status).toBe(403);
    expect(storedFiles()).toHaveLength(0);
  });

  it("gives another club's director, an Area Coordinator and staff without an act-as nothing", async () => {
    // Another club's director, and an Area Coordinator or staff user: none of them is a member of club-1.
    signedInAs("DIRECTOR", "club-9");
    for (const attempt of [() => post(png, "image/png"), () => GET(request("GET"), routeParams()), () => DELETE(request("DELETE"), routeParams())]) {
      expect([401, 403, 404]).toContain((await attempt()).status);
    }
    signedInAs(null);
    expect([401, 403, 404]).toContain((await post(png, "image/png")).status);
    expect(storedFiles()).toHaveLength(0);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("gives a person who is not signed in nothing", async () => {
    signedOut();
    expect((await GET(request("GET"), routeParams())).status).toBeGreaterThanOrEqual(401);
    expect((await post(png, "image/png")).status).toBeGreaterThanOrEqual(401);
    expect(storedFiles()).toHaveLength(0);
  });

  it("does not open a line that belongs to another club, even for its own director", async () => {
    await post(png, "image/png");
    // line-2 belongs to club-2; the director of club-1 asks for it under club-1.
    mocks.lines.get("line-2")!.receiptStorageKey = lineOf("line-1")!.receiptStorageKey;
    mocks.lines.get("line-2")!.receiptContentType = "image/png";
    expect((await GET(request("GET"), routeParams("club-1", "line-2"))).status).toBe(404);
    expect((await POST(await upload(png, "image/png"), routeParams("club-1", "line-2"))).status).toBe(404);
  });

  it("acts as the club's director for staff acting as one, and nobody else on staff", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-1", userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    expect((await post(png, "image/png")).status).toBe(201);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: "staff-1", action: "CLUB_LEDGER_RECEIPT_ADDED" }), expect.anything());
    // Acting as the director of a different club gives no access to this one (and this account directs no club).
    signedInAs(null);
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-9", userId: "staff-1", staffSessionId: "s", actAsId: "act-2" });
    expect([401, 403, 404]).toContain((await GET(request("GET"), routeParams())).status);
  });

  it("answers 404 when the club has the ledger switched off", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    expect((await post(png, "image/png")).status).toBe(404);
    expect((await GET(request("GET"), routeParams())).status).toBe(404);
    expect((await DELETE(request("DELETE"), routeParams())).status).toBe(404);
    expect(storedFiles()).toHaveLength(0);
  });
});

describe("what is refused", () => {
  it.each([
    ["an empty file", new Uint8Array(0), "image/png", "FILE_EMPTY", 422],
    ["an SVG", svg, "image/svg+xml", "FILE_TYPE_NOT_ALLOWED", 422],
    ["a script claiming to be a PNG", new Uint8Array(Buffer.from("<script>alert(1)</script>")), "image/png", "FILE_TYPE_NOT_ALLOWED", 422],
    ["a PDF claiming to be a PNG", pdf, "image/png", "FILE_TYPE_NOT_ALLOWED", 422],
    ["an SVG claiming to be a PNG", svg, "image/png", "FILE_TYPE_NOT_ALLOWED", 422],
    ["an unknown type", png, "text/html", "FILE_TYPE_NOT_ALLOWED", 422],
  ])("refuses %s and stores nothing", async (_name, bytes, type, code, status) => {
    const response = await post(bytes, type);
    expect(response.status).toBe(status);
    expect((await response.json() as { error: string }).error).toBe(code);
    expect(storedFiles()).toHaveLength(0);
    expect(lineOf("line-1")!.receiptStorageKey).toBeNull();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses a file over 10 MB, by its declared length and by its bytes", async () => {
    const declared = await POST(await upload(png, "image/png", "receipt.png", 11 * 1024 * 1024), routeParams());
    expect(declared.status).toBe(413);
    expect(() => verifyReceiptUpload(new Uint8Array(10 * 1024 * 1024 + 1), "image/png")).toThrow(/too large/);
    expect(storedFiles()).toHaveLength(0);
  });

  it("accepts a JPEG, a PNG and a PDF, and takes the type from the bytes when the browser sends none", () => {
    expect(verifyReceiptUpload(jpeg, "image/jpeg")).toBe("image/jpeg");
    expect(verifyReceiptUpload(png, "image/png")).toBe("image/png");
    expect(verifyReceiptUpload(pdf, "application/pdf")).toBe("application/pdf");
    expect(verifyReceiptUpload(png, "")).toBe("image/png");
  });

  it("accepts the older labels some browsers send for real JPEGs and PDFs, and still refuses SVG", () => {
    expect(verifyReceiptUpload(jpeg, "image/jpg")).toBe("image/jpeg");
    expect(verifyReceiptUpload(jpeg, "image/pjpeg")).toBe("image/jpeg");
    expect(verifyReceiptUpload(pdf, "application/x-pdf")).toBe("application/pdf");
    expect(() => verifyReceiptUpload(png, "image/svg+xml")).toThrow();
    // An alias that disagrees with the bytes is still refused.
    expect(() => verifyReceiptUpload(png, "image/jpg")).toThrow();
  });

  it("answers 422 for a body that is not a readable form", async () => {
    const body = new TextEncoder().encode("not multipart at all");
    const response = await POST(new Request(url, { method: "POST", headers: { origin: "https://events.imsda.test", "content-type": "multipart/form-data; boundary=xyz", "content-length": String(body.byteLength) }, body }), routeParams());
    expect(response.status).toBe(422);
  });

  it("refuses a second receipt on a line that has one", async () => {
    expect((await post(png, "image/png")).status).toBe(201);
    const again = await post(pdf, "application/pdf", "second.pdf");
    expect(again.status).toBe(409);
    expect(storedFiles()).toHaveLength(1);
  });

  it("refuses a request with no file", async () => {
    const empty = new Response(new FormData());
    const body = new Uint8Array(await empty.arrayBuffer());
    const response = await POST(new Request(url, { method: "POST", headers: { origin: "https://events.imsda.test", "content-type": empty.headers.get("content-type")!, "content-length": String(body.byteLength) }, body }), routeParams());
    expect(response.status).toBe(422);
  });
});

describe("storage", () => {
  it("stores under a generated name, never the uploader's, and keeps a sanitized label", async () => {
    const response = await post(png, "image/png", "../../../etc/passwd\\..\\win.ini.png");
    expect(response.status).toBe(201);
    const line = lineOf("line-1")!;
    const key = line.receiptStorageKey as string;
    expect(key).toMatch(/^club-ledger-receipts\/club-1\/[0-9a-f-]{36}\.png$/);
    expect(key).not.toMatch(/passwd|win\.ini|\.\./);
    expect(line.receiptFileName).not.toMatch(/[\\/]|\.\./);
    expect(existsSync(join(storageDir, key))).toBe(true);
    // Nothing was written outside the receipts folder.
    expect(existsSync(join(storageDir, "..", "etc"))).toBe(false);
  });

  it("deletes the file again when saving the line fails", async () => {
    mocks.prisma.clubLedgerEntry.update.mockRejectedValueOnce(new Error("database down"));
    expect((await post(png, "image/png")).status).toBeGreaterThanOrEqual(500);
    expect(storedFiles()).toHaveLength(0);
  });

  it("writes an audit entry with ids and sizes only, never the file name", async () => {
    await post(png, "image/png", "Coach Smith lunch receipt.png");
    const entry = mocks.writeAuditLog.mock.calls[0][0] as { action: string; summary: string; metadata: Record<string, unknown> };
    expect(entry.action).toBe("CLUB_LEDGER_RECEIPT_ADDED");
    expect(JSON.stringify(entry)).not.toMatch(/Coach|Smith|lunch/);
    expect(entry.metadata).toMatchObject({ organizationId: "club-1", entryId: "line-1", contentType: "image/png" });
  });
});

describe("opening a receipt", () => {
  it("sends the verified type with the safe headers and never caches", async () => {
    await post(png, "image/png", "lunch.png");
    const response = await GET(request("GET"), routeParams());
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Disposition")).toMatch(/^inline; filename="lunch\.png"/);
    expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
  });

  it("offers a PDF as a download, not inline", async () => {
    await post(pdf, "application/pdf", "invoice.pdf");
    const response = await GET(request("GET"), routeParams());
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("answers 404 for a line with no receipt", async () => {
    expect((await GET(request("GET"), routeParams())).status).toBe(404);
  });
});

describe("voided lines and removal", () => {
  it("keeps a voided line's receipt: it still opens, and nothing new can be attached", async () => {
    await post(png, "image/png");
    lineOf("line-1")!.voidedAt = new Date("2026-11-20T00:00:00Z");
    expect((await GET(request("GET"), routeParams())).status).toBe(200);
    expect(storedFiles()).toHaveLength(1);
    mocks.lines.get("line-1")!.receiptStorageKey = null;
    mocks.lines.get("line-1")!.receiptContentType = null;
    expect((await post(png, "image/png")).status).toBe(409);
  });

  it("removes the file and records who and when without the file name", async () => {
    await post(png, "image/png", "private name.png");
    mocks.writeAuditLog.mockClear();
    const response = await DELETE(request("DELETE"), routeParams());
    expect(response.status).toBe(200);
    expect(storedFiles()).toHaveLength(0);
    expect(lineOf("line-1")).toMatchObject({ receiptStorageKey: null, receiptFileName: null, receiptContentType: null });
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
    const entry = mocks.writeAuditLog.mock.calls[0][0] as { action: string; metadata: Record<string, unknown> };
    expect(entry.action).toBe("CLUB_LEDGER_RECEIPT_REMOVED");
    expect(entry.metadata).toMatchObject({ organizationId: "club-1", entryId: "line-1", actorAttendeeAccountId: "account-1" });
    expect(JSON.stringify(entry)).not.toMatch(/private name/);
    expect((await GET(request("GET"), routeParams())).status).toBe(404);
  });

  it("removes a voided line's receipt too, and says so when there is none", async () => {
    await post(png, "image/png");
    lineOf("line-1")!.voidedAt = new Date("2026-11-20T00:00:00Z");
    expect((await DELETE(request("DELETE"), routeParams())).status).toBe(200);
    expect((await DELETE(request("DELETE"), routeParams())).status).toBe(404);
  });
});

describe("replacing a receipt", () => {
  const postReplace = async (bytes: Uint8Array, type: string) => {
    const form = new FormData();
    form.append("file", new File([bytes as BlobPart], "new.png", { type }));
    form.append("replace", "1");
    const encoded = new Response(form);
    const body = new Uint8Array(await encoded.arrayBuffer());
    return POST(new Request(url, {
      method: "POST",
      headers: { origin: "https://events.imsda.test", "content-type": encoded.headers.get("content-type")!, "content-length": String(body.byteLength) },
      body,
    }), routeParams());
  };

  it("swaps the file, deletes the old one and audits it as a replacement, ids only", async () => {
    await post(png, "image/png");
    const oldKey = lineOf("line-1")!.receiptStorageKey;
    mocks.writeAuditLog.mockClear();
    expect((await postReplace(jpeg, "image/jpeg")).status).toBe(201);
    expect(lineOf("line-1")!.receiptStorageKey).not.toBe(oldKey);
    expect(lineOf("line-1")!.receiptContentType).toBe("image/jpeg");
    expect(storedFiles()).toHaveLength(1);
    const entry = mocks.writeAuditLog.mock.calls[0][0] as { action: string; metadata: Record<string, unknown> };
    expect(entry.action).toBe("CLUB_LEDGER_RECEIPT_REPLACED");
    expect(JSON.stringify(entry)).not.toMatch(/new\.png/);
  });

  it("refuses a replacement on a voided line and keeps the old file", async () => {
    await post(png, "image/png");
    lineOf("line-1")!.voidedAt = new Date("2026-11-20T00:00:00Z");
    const oldKey = lineOf("line-1")!.receiptStorageKey;
    expect((await postReplace(jpeg, "image/jpeg")).status).toBe(409);
    expect(lineOf("line-1")!.receiptStorageKey).toBe(oldKey);
    expect(storedFiles()).toHaveLength(1);
  });

  it("refuses a replacement on a line whose receipts are no longer kept, and leaves no new file", async () => {
    vi.stubEnv("CLUB_LEDGER_RECEIPT_EXPIRY", "on");
    await post(png, "image/png");
    const oldKey = lineOf("line-1")!.receiptStorageKey;
    lineOf("line-1")!.occurredOn = "2025-03-01";
    const response = await postReplace(jpeg, "image/jpeg");
    expect(response.status).toBe(409);
    expect(((await response.json()) as { message: string }).message).toBe("Receipts for 2025 are no longer kept.");
    expect(lineOf("line-1")!.receiptStorageKey).toBe(oldKey);
    expect(storedFiles()).toHaveLength(1);
  });

  it("still refuses a second receipt when the request does not say replace", async () => {
    await post(png, "image/png");
    expect((await post(pdf, "application/pdf")).status).toBe(409);
    expect(storedFiles()).toHaveLength(1);
  });
});

describe("audited reads", () => {
  it("records each time a receipt is opened, with ids and type only", async () => {
    await post(png, "image/png", "private name.png");
    mocks.writeAuditLog.mockClear();
    expect((await GET(request("GET"), routeParams())).status).toBe(200);
    const entry = mocks.writeAuditLog.mock.calls[0][0] as { action: string; metadata: Record<string, unknown> };
    expect(entry.action).toBe("CLUB_LEDGER_RECEIPT_VIEWED");
    expect(entry.metadata).toMatchObject({ organizationId: "club-1", entryId: "line-1", contentType: "image/png", actorAttendeeAccountId: "account-1" });
    expect(JSON.stringify(entry)).not.toMatch(/private name/);
  });

  it("does not send the file when the record can't be written, and records nothing for a refused person", async () => {
    await post(png, "image/png");
    mocks.writeAuditLog.mockRejectedValueOnce(new Error("synthetic"));
    expect((await GET(request("GET"), routeParams())).status).toBe(500);
    signedInAs("REGISTRAR");
    mocks.writeAuditLog.mockClear();
    expect((await GET(request("GET"), routeParams())).status).toBe(403);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("a line past its keep time (expiry switched on)", () => {
  beforeEach(() => { vi.stubEnv("CLUB_LEDGER_RECEIPT_EXPIRY", "on"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("refuses a new receipt with a clear 409 and writes no file", async () => {
    lineOf("line-1")!.occurredOn = "2025-03-01";
    const response = await post(png, "image/png");
    expect(response.status).toBe(409);
    expect(((await response.json()) as { message: string }).message).toBe("Receipts for 2025 are no longer kept.");
    expect(storedFiles()).toHaveLength(0);
    expect(lineOf("line-1")!.receiptStorageKey).toBeNull();
  });

  it("refuses a date change that moves a line with a receipt into such a year", async () => {
    await post(png, "image/png");
    mocks.prisma.clubLedgerEntry.updateMany.mockResolvedValue({ count: 1 });
    const input = { kind: "EXPENSE", amountCents: 500, occurredOn: "2025-03-01", category: "Supplies", description: "Paper", counterparty: null } as never;
    await expect(updateClubLedgerEntry("club-1", "line-1", input, { editProfile: true } as never, { accountId: "account-1" }))
      .rejects.toMatchObject({ code: "RECEIPT_EXPIRED", message: "Receipts for 2025 are no longer kept." });
    expect(mocks.prisma.clubLedgerEntry.updateMany).not.toHaveBeenCalled();
  });
});

describe("keeping receipts for the club year, then deleting them (expiry switched on)", () => {
  beforeEach(() => { vi.stubEnv("CLUB_LEDGER_RECEIPT_EXPIRY", "on"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("expires a year once Dec 31 plus the grace days has passed", () => {
    expect(clubLedgerReceiptsExpiredThroughYear("2027-03-30")).toBe(2025);
    expect(clubLedgerReceiptsExpiredThroughYear("2027-04-01")).toBe(2026);
    expect(isClubLedgerReceiptExpired("2026-06-15", "2027-03-15")).toBe(false);
    expect(isClubLedgerReceiptExpired("2026-06-15", "2027-04-15")).toBe(true);
    expect(isClubLedgerReceiptExpired("2027-01-02", "2027-12-31")).toBe(false);
  });

  it("deletes an expired receipt's file and fields, keeps the line, and audits ids only", async () => {
    await post(png, "image/png", "private name.png");
    const key = lineOf("line-1")!.receiptStorageKey;
    mocks.prisma.clubLedgerEntry.findMany.mockResolvedValue([{ id: "line-1", organizationId: "club-1", receiptStorageKey: key }]);
    mocks.prisma.clubLedgerEntry.updateMany.mockImplementation(async ({ where, data }: { where: { id: string; receiptStorageKey: string }; data: Record<string, unknown> }) => {
      const row = mocks.lines.get(where.id)!;
      if (row.receiptStorageKey !== where.receiptStorageKey) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    });
    mocks.writeAuditLog.mockClear();
    const result = await deleteExpiredClubLedgerReceipts(new Date("2027-06-01T12:00:00Z"));
    expect(result).toEqual({ deleted: 1, failed: 0, wouldDelete: 0 });
    const query = mocks.prisma.clubLedgerEntry.findMany.mock.calls[0][0] as { where: { occurredOn: { lt: string } } };
    expect(query.where.occurredOn.lt).toBe("2027-01-01");
    expect(storedFiles()).toHaveLength(0);
    expect(lineOf("line-1")).toMatchObject({ kind: "EXPENSE", receiptStorageKey: null, receiptFileName: null });
    const entry = mocks.writeAuditLog.mock.calls[0][0] as { action: string; metadata: Record<string, unknown> };
    expect(entry.action).toBe("CLUB_LEDGER_RECEIPT_EXPIRED");
    expect(entry.metadata).toEqual({ organizationId: "club-1", entryId: "line-1" });
  });

  it("leaves a receipt alone when the line points at a different file by then", async () => {
    await post(png, "image/png");
    mocks.prisma.clubLedgerEntry.findMany.mockResolvedValue([{ id: "line-1", organizationId: "club-1", receiptStorageKey: "club-ledger-receipts/club-1/old.png" }]);
    mocks.prisma.clubLedgerEntry.updateMany.mockResolvedValue({ count: 0 });
    expect(await deleteExpiredClubLedgerReceipts(new Date("2027-06-01T12:00:00Z"))).toEqual({ deleted: 0, failed: 0, wouldDelete: 0 });
    expect(storedFiles()).toHaveLength(1);
  });

  it("carries on past a line that fails, counts it, and logs ids only", async () => {
    mocks.prisma.clubLedgerEntry.findMany.mockResolvedValue([
      { id: "bad-line", organizationId: "club-1", receiptStorageKey: "club-ledger-receipts/club-1/a.png" },
      { id: "good-line", organizationId: "club-1", receiptStorageKey: "club-ledger-receipts/club-1/b.png" },
    ]);
    mocks.prisma.clubLedgerEntry.updateMany
      .mockRejectedValueOnce(new Error("database went away"))
      .mockResolvedValueOnce({ count: 1 });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await deleteExpiredClubLedgerReceipts(new Date("2027-06-01T12:00:00Z"))).toEqual({ deleted: 1, failed: 1, wouldDelete: 0 });
    } finally {
      logged.mockRestore();
    }
    const audited = mocks.writeAuditLog.mock.calls.map((call) => (call[0] as { entityId: string }).entityId);
    expect(audited).toEqual(["good-line"]);
  });
});

describe("automatic expiry is off by default", () => {
  const sweepNow = new Date("2027-06-01T12:00:00Z");

  it("is on only for the exact value on", () => {
    expect(clubLedgerReceiptExpiryEnabled({})).toBe(false);
    expect(clubLedgerReceiptExpiryEnabled({ CLUB_LEDGER_RECEIPT_EXPIRY: "" })).toBe(false);
    expect(clubLedgerReceiptExpiryEnabled({ CLUB_LEDGER_RECEIPT_EXPIRY: "true" })).toBe(false);
    expect(clubLedgerReceiptExpiryEnabled({ CLUB_LEDGER_RECEIPT_EXPIRY: "1" })).toBe(false);
    expect(clubLedgerReceiptExpiryEnabled({ CLUB_LEDGER_RECEIPT_EXPIRY: "on" })).toBe(true);
  });

  it("the sweep deletes nothing: the 2025 receipt, its file and fields stay, no audit row, and only a count comes back", async () => {
    lineOf("line-1")!.occurredOn = "2025-03-01";
    await post(png, "image/png");
    const before = { ...lineOf("line-1")! };
    expect(before.receiptStorageKey).toBeTruthy();
    mocks.prisma.clubLedgerEntry.count.mockResolvedValue(1);
    mocks.prisma.clubLedgerEntry.updateMany.mockClear();
    mocks.prisma.clubLedgerEntry.findMany.mockClear();
    mocks.writeAuditLog.mockClear();
    const result = await deleteExpiredClubLedgerReceipts(sweepNow);
    expect(result).toEqual({ deleted: 0, failed: 0, wouldDelete: 1 });
    const query = mocks.prisma.clubLedgerEntry.count.mock.calls[0][0] as { where: { occurredOn: { lt: string } } };
    expect(query.where.occurredOn.lt).toBe("2027-01-01");
    expect(mocks.prisma.clubLedgerEntry.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.clubLedgerEntry.findMany).not.toHaveBeenCalled();
    expect(storedFiles()).toHaveLength(1);
    expect(lineOf("line-1")).toEqual(before);
    expect(mocks.writeAuditLog.mock.calls.some((call) => (call[0] as { action: string }).action === "CLUB_LEDGER_RECEIPT_EXPIRED")).toBe(false);
  });

  it("a receipt on a 2025 line is still downloadable, and the open is audited", async () => {
    lineOf("line-1")!.occurredOn = "2025-03-01";
    await post(png, "image/png");
    mocks.writeAuditLog.mockClear();
    const response = await GET(request("GET"), routeParams());
    expect(response.status).toBe(200);
    expect(mocks.writeAuditLog.mock.calls.some((call) => (call[0] as { action: string }).action === "CLUB_LEDGER_RECEIPT_VIEWED")).toBe(true);
  });

  it("attaching to an old-year line works, and so does a date change on a line with a receipt", async () => {
    lineOf("line-1")!.occurredOn = "2025-03-01";
    expect((await post(png, "image/png")).status).toBe(201);
    expect(lineOf("line-1")!.receiptStorageKey).toBeTruthy();
    mocks.prisma.clubLedgerEntry.updateMany.mockResolvedValue({ count: 1 });
    const input = { kind: "EXPENSE", amountCents: 500, occurredOn: "2025-04-01", category: "Supplies", description: "Paper", counterparty: null } as never;
    await expect(updateClubLedgerEntry("club-1", "line-1", input, { editProfile: true } as never, { accountId: "account-1" })).resolves.not.toThrow();
  });
});

describe("the migration and the schema", () => {
  const sql = readFileSync(join(process.cwd(), "prisma/migrations/20270201300000_club_ledger_receipt_files/migration.sql"), "utf8");

  it("is additive: only new nullable columns on the ledger table", () => {
    expect(sql).not.toMatch(/\bDROP\b|ALTER COLUMN|NOT NULL|UPDATE |DELETE /i);
    expect(sql.match(/ADD COLUMN/g)).toHaveLength(8);
    for (const column of ["receiptStorageKey", "receiptFileName", "receiptContentType", "receiptByteSize", "receiptChecksum", "receiptAddedAt", "receiptAddedByAccountId", "receiptAddedByUserId"]) {
      expect(sql).toContain(`"${column}"`);
      expect(readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8")).toContain(column);
    }
  });
});

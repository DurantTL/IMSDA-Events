import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The constituency session routes (#2047, slice 1): only a conference system administrator, and only where the module is on.
 * Session, module state and the repository are stubbed, so these check the gate each route puts in front of the delegate list.
 * Synthetic names only.
 */
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  isModuleEnabled: vi.fn(),
  listDelegates: vi.fn(),
  createDelegate: vi.fn(),
  updateDelegate: vi.fn(),
  removeDelegate: vi.fn(),
  previewDelegateImport: vi.fn(),
  confirmDelegateImport: vi.fn(),
  auditDelegateExport: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: mocks.isModuleEnabled }));
vi.mock("@/modules/constituency-session/repository", () => ({
  listDelegates: mocks.listDelegates,
  createDelegate: mocks.createDelegate,
  updateDelegate: mocks.updateDelegate,
  removeDelegate: mocks.removeDelegate,
  previewDelegateImport: mocks.previewDelegateImport,
  confirmDelegateImport: mocks.confirmDelegateImport,
  auditDelegateExport: mocks.auditDelegateExport,
}));

import { POST as postDelegate } from "@/app/api/events/[eventId]/constituency/delegates/route";
import { DELETE as deleteDelegate, PATCH as patchDelegate } from "@/app/api/events/[eventId]/constituency/delegates/[delegateId]/route";
import { POST as postImport } from "@/app/api/events/[eventId]/constituency/delegates/import/route";
import { GET as getExport } from "@/app/api/events/[eventId]/constituency/delegates/export/route";

const sysadmin = { id: "admin-1", email: "admin@example.test", displayName: "Admin", globalRole: "SYSTEM_ADMIN" };
const eventAdmin = { id: "staff-1", email: "staff@example.test", displayName: "Staff", globalRole: null };
const base = "https://events.imsda.test/api/events/event-1/constituency/delegates";
const context = { params: Promise.resolve({ eventId: "event-1" }) };
const rowContext = { params: Promise.resolve({ eventId: "event-1", delegateId: "d-1" }) };
const json = (payload: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
const form = { firstName: "Avery", lastName: "Sample", churchName: "Maple Grove", delegateType: "REGULAR" };

const everyRoute = () => [
  () => postDelegate(new Request(base, json(form)), context),
  () => patchDelegate(new Request(`${base}/d-1`, json(form, "PATCH")), rowContext),
  () => deleteDelegate(new Request(`${base}/d-1`, { method: "DELETE" }), rowContext),
  () => postImport(new Request(`${base}/import`, json({ mode: "preview", csv: "name,church,type\nA B,C,regular\n" })), context),
  () => getExport(new Request(`${base}/export`), context),
];

const repositoryCalls = () => [mocks.listDelegates, mocks.createDelegate, mocks.updateDelegate, mocks.removeDelegate, mocks.previewDelegateImport, mocks.confirmDelegateImport, mocks.auditDelegateExport];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: sysadmin });
  mocks.isModuleEnabled.mockResolvedValue(true);
  mocks.listDelegates.mockResolvedValue([]);
  mocks.createDelegate.mockResolvedValue({ id: "d-1" });
  mocks.updateDelegate.mockResolvedValue({ id: "d-1" });
  mocks.removeDelegate.mockResolvedValue(undefined);
  mocks.previewDelegateImport.mockResolvedValue({ counts: { NEW: 1, UPDATED: 0, UNCHANGED: 0, PROBLEM: 0 }, digest: "a".repeat(32), rows: [] });
  mocks.confirmDelegateImport.mockResolvedValue({ importBatchId: "b-1", created: 1, updated: 0, unchanged: 0, skipped: 0 });
});

describe("who may use the delegate list (#2047)", () => {
  it("refuses everyone who is not a system administrator, on every route, and reads nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: eventAdmin });
    for (const call of everyRoute()) {
      const response = await call();
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe("PERMISSION_DENIED");
    }
    for (const call of repositoryCalls()) expect(call).not.toHaveBeenCalled();
    expect(mocks.isModuleEnabled).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    for (const call of everyRoute()) expect((await call()).status).toBe(401);
    for (const call of repositoryCalls()) expect(call).not.toHaveBeenCalled();
  });

  it("answers 404 and reads nothing while the module is off, even for a system administrator", async () => {
    mocks.isModuleEnabled.mockResolvedValue(false);
    for (const call of everyRoute()) {
      const response = await call();
      expect(response.status).toBe(404);
      expect((await response.json()).error).toBe("MODULE_DISABLED");
    }
    for (const call of repositoryCalls()) expect(call).not.toHaveBeenCalled();
    expect(mocks.isModuleEnabled).toHaveBeenCalledWith("event-1", "constituency-session");
  });

  it("lets a system administrator add, change, remove, preview, confirm and export", async () => {
    expect((await postDelegate(new Request(base, json(form)), context)).status).toBe(201);
    expect(mocks.createDelegate).toHaveBeenCalledWith("event-1", "admin-1", expect.objectContaining({ firstName: "Avery", email: "", alternateForId: null }));
    expect((await patchDelegate(new Request(`${base}/d-1`, json(form, "PATCH")), rowContext)).status).toBe(200);
    expect(mocks.updateDelegate).toHaveBeenCalledWith("event-1", "d-1", "admin-1", expect.any(Object));
    expect((await deleteDelegate(new Request(`${base}/d-1`, { method: "DELETE" }), rowContext)).status).toBe(200);
    expect(mocks.removeDelegate).toHaveBeenCalledWith("event-1", "d-1", "admin-1");
    expect((await postImport(new Request(`${base}/import`, json({ mode: "preview", csv: "x" })), context)).status).toBe(200);
    expect((await postImport(new Request(`${base}/import`, json({ mode: "confirm", csv: "x", digest: "a".repeat(32) })), context)).status).toBe(201);
    const exported = await getExport(new Request(`${base}/export`), context);
    expect(exported.status).toBe(200);
    expect(exported.headers.get("Content-Disposition")).toMatch(/constituency-delegates/);
    expect(mocks.auditDelegateExport).toHaveBeenCalledWith("event-1", "admin-1", 0);
  });
});

describe("what the routes accept (#2047)", () => {
  it("rejects a bad delegate with a plain message and does not save", async () => {
    const response = await postDelegate(new Request(base, json({ ...form, firstName: " " })), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "INVALID_REQUEST", message: "Enter a first name.", field: "firstName" });
    expect(mocks.createDelegate).not.toHaveBeenCalled();
  });

  it("names every field problem in one answer, church included", async () => {
    const response = await postDelegate(new Request(base, json({ ...form, firstName: " ", churchName: "", email: "not-an-email" })), context);
    const body = await response.json();
    expect(body.problems.map((problem: { field: string }) => problem.field)).toEqual(["firstName", "churchName", "email"]);
    expect(JSON.stringify(body)).not.toContain("not-an-email");
  });

  it("rejects an unknown field, a bad digest and an oversize body", async () => {
    expect((await postDelegate(new Request(base, json({ ...form, extra: true })), context)).status).toBe(400);
    expect((await postImport(new Request(`${base}/import`, json({ mode: "confirm", csv: "x", digest: "nope" })), context)).status).toBe(400);
    const tooBig = await postDelegate(new Request(base, { method: "POST", headers: { "content-length": "999999" }, body: "{}" }), context);
    expect(tooBig.status).toBe(413);
    expect(mocks.confirmDelegateImport).not.toHaveBeenCalled();
    expect(mocks.createDelegate).not.toHaveBeenCalled();
  });

  it("never echoes the request in an error", async () => {
    const response = await postDelegate(new Request(base, json({ ...form, lastName: "Distinctive-Synthetic-Surname", email: "nope" })), context);
    expect(JSON.stringify(await response.json())).not.toContain("Distinctive-Synthetic-Surname");
  });
});

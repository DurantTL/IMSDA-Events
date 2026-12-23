import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  getPrisma: vi.fn(),
  saveSetting: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: deps.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: deps.findActiveMembership }));
vi.mock("@/lib/prisma", () => ({ getPrisma: deps.getPrisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/form-uploads/repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/form-uploads/repository")>();
  return { ...actual, saveFormUploadFieldSetting: deps.saveSetting };
});

import { GET as readUpload } from "@/app/api/events/[eventId]/form-uploads/[uploadId]/route";
import { POST as issueAccess } from "@/app/api/events/[eventId]/form-uploads/[uploadId]/access/route";
import { PUT as placeHold, DELETE as releaseHold } from "@/app/api/events/[eventId]/form-uploads/[uploadId]/hold/route";
import { PUT as saveSettings } from "@/app/api/events/[eventId]/forms/[formId]/upload-settings/route";
import { FormUploadError } from "@/modules/form-uploads/policy";

const uploadParams = { params: Promise.resolve({ eventId: "event_1", uploadId: "upload_1" }) };
const formParams = { params: Promise.resolve({ eventId: "event_1", formId: "form_1" }) };
const settingsBody = { fieldKey: "signed_release", fieldLabel: "Signed release", enabled: true, purpose: "SIGNED_FORM", retentionRule: "SAME_YEAR", authorizedRoles: ["REGISTRATION_MANAGER"], allowedTypes: ["application/pdf"], maxBytes: 1024 };
const put = (body: unknown) => new Request("https://events.imsda.test/x", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  deps.getCurrentSession.mockResolvedValue({ user: null });
});

describe("form upload routes (#151)", () => {
  it("answers a signed-out fetch and access request with 401, never the file", async () => {
    expect((await readUpload(new Request("https://events.imsda.test/x?token=abc"), uploadParams)).status).toBe(401);
    expect((await issueAccess(new Request("https://events.imsda.test/x", { method: "POST" }), uploadParams)).status).toBe(401);
    expect(deps.getPrisma).not.toHaveBeenCalled();
  });

  it("answers someone with no assignment on the event with 403", async () => {
    deps.getCurrentSession.mockResolvedValue({ user: { id: "u", email: "a@example.test", displayName: "A" } });
    deps.findActiveMembership.mockResolvedValue(null);
    const response = await readUpload(new Request("https://events.imsda.test/x?token=abc"), uploadParams);
    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("refuses a fetch with no token before looking up any file's contents", async () => {
    deps.getCurrentSession.mockResolvedValue({ user: { id: "u", email: "a@example.test", displayName: "A", globalRole: "SYSTEM_ADMIN" } });
    const response = await readUpload(new Request("https://events.imsda.test/x"), uploadParams);
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("ACCESS_INVALID");
  });

  it("answers a signed-out or unassigned retention hold request with 401 or 403 and touches nothing", async () => {
    const hold = (method: string) => new Request("https://events.imsda.test/x", { method });
    expect((await placeHold(hold("PUT"), uploadParams)).status).toBe(401);
    expect((await releaseHold(hold("DELETE"), uploadParams)).status).toBe(401);
    deps.getCurrentSession.mockResolvedValue({ user: { id: "u", email: "a@example.test", displayName: "A" } });
    deps.findActiveMembership.mockResolvedValue(null);
    expect((await placeHold(hold("PUT"), uploadParams)).status).toBe(403);
    expect((await releaseHold(hold("DELETE"), uploadParams)).status).toBe(403);
    expect(deps.getPrisma).not.toHaveBeenCalled();
  });

  it("only lets staff with form access change upload settings", async () => {
    deps.getCurrentSession.mockResolvedValue({ user: { id: "u", email: "a@example.test", displayName: "A" } });
    deps.findActiveMembership.mockResolvedValue({ eventId: "event_1", userId: "u", role: "CHECK_IN_STAFF", status: "ACTIVE", permissions: [] });
    expect((await saveSettings(put(settingsBody), formParams)).status).toBe(403);
    expect(deps.saveSetting).not.toHaveBeenCalled();
  });

  it("answers a protected purpose with 422 and the plain-language reason", async () => {
    deps.getCurrentSession.mockResolvedValue({ user: { id: "u", email: "a@example.test", displayName: "A", globalRole: "SYSTEM_ADMIN" } });
    deps.saveSetting.mockRejectedValue(new FormUploadError("PURPOSE_PROTECTED"));
    const response = await saveSettings(put({ ...settingsBody, purpose: "INSURANCE_CARD" }), formParams);
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe("PURPOSE_PROTECTED");
  });

  it("rejects a malformed body without saving", async () => {
    deps.getCurrentSession.mockResolvedValue({ user: { id: "u", email: "a@example.test", displayName: "A", globalRole: "SYSTEM_ADMIN" } });
    expect((await saveSettings(put({ ...settingsBody, extra: 1 }), formParams)).status).toBe(422);
    expect(deps.saveSetting).not.toHaveBeenCalled();
  });
});

describe("uploads stay out of everything general (#151)", () => {
  it("is referenced only by the form-uploads module, its routes, event deletion, anonymization and the sweep", () => {
    const root = path.resolve(__dirname, "..");
    const files = execFileSync("git", ["ls-files", "app", "components", "lib", "modules", "scripts"], { cwd: root, encoding: "utf8" }).split("\n").filter((file) => /\.(ts|tsx)$/.test(file));
    const allowed = [
      /^modules\/form-uploads\//,
      /^app\/api\/events\/\[eventId\]\/form-uploads\//,
      /^app\/api\/events\/\[eventId\]\/forms\/\[formId\]\/upload-settings\//,
      /^modules\/events\/deletion-repository\.ts$/,
      /^app\/api\/internal\/outbox\/sweep\/route\.ts$/,
      // The registrant's and staff file panels and the public form's note (#151) use the registrant module, never the rows.
      /^app\/api\/public\/manage\/\[token\]\/uploads\//,
      /^app\/\(public\)\/manage\/\[token\]\/page\.tsx$/,
      /^modules\/forms\/public-repository\.ts$/,
      /^components\/public-registration-files\.tsx$/,
      // Anonymizing a person deletes their files (#151); the staff screen reads counts only.
      /^modules\/people\/anonymization(?:-staff)?\.ts$/,
      // Message files (#178) compare checksums only, to refuse sending a registrant's own paperwork.
      /^modules\/communications\/message-files\.ts$/,
    ];
    const offenders = files.filter((file) => !allowed.some((pattern) => pattern.test(file)) && /\bformUpload(?:FieldSetting)?\b|form-uploads\/(?:repository|registrant)/.test(readFileSync(path.join(root, file), "utf8")));
    expect(offenders).toEqual([]);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  rateAllowed: true,
  access: { registrationId: "reg_1", eventId: "event_1" } as { registrationId: string; eventId: string } | null,
  add: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/rate-limit/service", () => ({ checkPublicManageRateLimit: async () => ({ allowed: deps.rateAllowed, decisions: [] }) }));
vi.mock("@/modules/public-access/repository", () => ({ authorizeRegistrationAccessToken: async () => deps.access }));
vi.mock("@/modules/form-uploads/registrant", () => ({ addRegistrantUpload: deps.add, removeRegistrantUpload: deps.remove }));

import { POST } from "@/app/api/public/manage/[token]/uploads/route";
import { DELETE } from "@/app/api/public/manage/[token]/uploads/[uploadId]/route";
import { FORM_UPLOAD_MAX_BYTES, FormUploadError } from "@/modules/form-uploads/policy";

const url = "http://localhost:3000/api/public/manage/synthetic-token/uploads";
const headers = { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" };
const params = { params: Promise.resolve({ token: "synthetic-token" }) };

function post(size = 10, extra: Record<string, string> = {}) {
  const form = new FormData();
  form.set("fieldKey", "signed_release");
  form.set("file", new File([new Uint8Array(size)], "release.pdf", { type: "application/pdf" }));
  return new Request(url, { method: "POST", headers: { ...headers, ...extra }, body: form });
}

beforeEach(() => {
  deps.rateAllowed = true;
  deps.access = { registrationId: "reg_1", eventId: "event_1" };
  deps.add.mockReset().mockResolvedValue([]);
  deps.remove.mockReset().mockResolvedValue([]);
});

describe("registrant upload routes (#151)", () => {
  it("takes a file for the registration the link names, privately", async () => {
    const response = await POST(post(), params);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(deps.add).toHaveBeenCalledWith(deps.access, expect.objectContaining({ fieldKey: "signed_release", claimedType: "application/pdf", fileName: "release.pdf" }));
  });

  it("refuses another origin, a spent rate limit and a dead link", async () => {
    expect((await POST(post(10, { origin: "http://example.invalid", "sec-fetch-site": "cross-site" }), params)).status).toBe(403);
    deps.rateAllowed = false;
    expect((await POST(post(), params)).status).toBe(429);
    deps.rateAllowed = true;
    deps.access = null;
    expect((await POST(post(), params)).status).toBe(404);
    expect(deps.add).not.toHaveBeenCalled();
  });

  it("refuses a body over the cap without handing it on", async () => {
    const response = await POST(post(FORM_UPLOAD_MAX_BYTES + 100 * 1024), params);
    expect(response.status).toBe(413);
    expect(deps.add).not.toHaveBeenCalled();
  });

  it("removes only through the link's registration and passes refusals on", async () => {
    deps.remove.mockRejectedValue(new FormUploadError("UPLOAD_NOT_FOUND"));
    const response = await DELETE(new Request(`${url}/upload_9`, { method: "DELETE", headers }), { params: Promise.resolve({ token: "synthetic-token", uploadId: "upload_9" }) });
    expect(response.status).toBe(404);
    expect(deps.remove).toHaveBeenCalledWith(deps.access, "upload_9");
  });
});

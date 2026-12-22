import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ checkDocumentLinkDownloadRateLimit: vi.fn(), findDocumentLink: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/rate-limit/service", () => ({ checkDocumentLinkDownloadRateLimit: mocks.checkDocumentLinkDownloadRateLimit }));
vi.mock("@/modules/communications/document-links", () => ({ findDocumentLink: mocks.findDocumentLink }));
vi.mock("@/modules/events/asset-storage", () => ({ readAsset: vi.fn() }));

import { GET } from "@/app/api/public/documents/[token]/route";

const call = () => GET(new Request("https://events.imsda.test/api/public/documents/abc.def"), { params: Promise.resolve({ token: "abc.def" }) });

beforeEach(() => vi.clearAllMocks());

describe("public document download limit (#178)", () => {
  it("refuses before looking the link up once the limit is reached", async () => {
    mocks.checkDocumentLinkDownloadRateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await call()).status).toBe(429);
    expect(mocks.findDocumentLink).not.toHaveBeenCalled();
  });

  it("looks the link up within the limit", async () => {
    mocks.checkDocumentLinkDownloadRateLimit.mockResolvedValue({ allowed: true, decisions: [] });
    mocks.findDocumentLink.mockResolvedValue({ state: "unknown" });
    expect((await call()).status).toBe(404);
  });
});

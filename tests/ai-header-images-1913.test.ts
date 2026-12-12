import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";

// #1913 part 2: the AI header image generator. Synthetic data only; no call leaves the test (a fake adapter and a fake fetch).
const mocks = vi.hoisted(() => ({
  readOpenAiKey: vi.fn(),
  isOpenAiKeyConfigured: vi.fn(),
  reserveImages: vi.fn(),
  refundImages: vi.fn(),
  getUsage: vi.fn(),
  writeAuditLog: vi.fn(),
  logWarn: vi.fn(),
  addGeneratedImageToLibrary: vi.fn(),
  authorizeImageLibrary: vi.fn(),
  getCurrentSession: vi.fn(),
  reserveScopedImages: vi.fn(),
  settleScopeReservation: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logWarn: mocks.logWarn, logError: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/lib/request-context", () => ({ currentCorrelationId: () => "corr-1", withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/image-generation/key-settings", () => ({
  readOpenAiKey: mocks.readOpenAiKey,
  isOpenAiKeyConfigured: mocks.isOpenAiKeyConfigured,
  AiImageSettingsError: class AiImageSettingsError extends Error {},
  getAiImageSettingsView: vi.fn(),
  removeOpenAiKey: vi.fn(),
  saveMonthlyCap: vi.fn(),
  saveOpenAiKey: vi.fn(),
}));
vi.mock("@/modules/image-generation/usage", () => ({ reserveImages: mocks.reserveImages, refundImages: mocks.refundImages, getUsage: mocks.getUsage }));
vi.mock("@/modules/image-generation/scope-limits", () => ({ reserveScopedImages: mocks.reserveScopedImages, settleScopeReservation: mocks.settleScopeReservation }));
vi.mock("@/modules/events/image-library", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/events/image-library")>()),
  addGeneratedImageToLibrary: mocks.addGeneratedImageToLibrary,
}));
vi.mock("@/modules/events/image-library-http", () => ({ authorizeImageLibrary: mocks.authorizeImageLibrary }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));

import { AccessDeniedError } from "@/modules/access/authorization";
import {
  createFakeImageAdapter,
  createOpenAiImageAdapter,
  ImageGenerationError,
  OPENAI_IMAGE_MODEL,
  OPENAI_IMAGE_SIZE,
  setImageGenerationAdapterForTests,
} from "@/modules/image-generation/adapter";
import { finishHeaderImage } from "@/modules/image-generation/finish";
import {
  buildHeaderPrompt,
  checkDescription,
  clampOptionCount,
  HEADER_HEIGHT,
  HEADER_NAVY,
  HEADER_WIDTH,
  usageMonthKey,
} from "@/modules/image-generation/house-style";
import { generateHeaderOptions, getHeaderGeneratorStatus, HeaderImageError, saveChosenHeaderImage } from "@/modules/image-generation/header-images";
import { GET as statusRoute, POST as generateRoute } from "@/app/api/events/[eventId]/image-library/generate/route";
import { POST as saveRoute } from "@/app/api/events/[eventId]/image-library/generate/save/route";
import { DELETE as adminDelete, PATCH as adminPatch, PUT as adminPut } from "@/app/api/admin/platform-settings/ai-images/route";

const KEY = "sk-test-0123456789abcdefghijkl";
const ctx = { params: Promise.resolve({ eventId: "event_1" }) };
const origin = "https://events.imsda.test";
const post = (path: string, body: unknown) =>
  new Request(`${origin}${path}`, { method: "POST", headers: { origin, "content-type": "application/json", "content-length": "500" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  setImageGenerationAdapterForTests(null);
  mocks.refundImages.mockResolvedValue(undefined);
  mocks.readOpenAiKey.mockResolvedValue(KEY);
  mocks.isOpenAiKeyConfigured.mockResolvedValue(true);
  mocks.reserveImages.mockImplementation(async (count: number) => ({ ok: true, month: "2026-12", used: count, cap: 20 }));
  mocks.getUsage.mockResolvedValue({ month: "2026-12", used: 4, cap: 20 });
  mocks.reserveScopedImages.mockResolvedValue({ ok: true, auditId: "audit_1" });
  mocks.settleScopeReservation.mockResolvedValue(undefined);
  mocks.authorizeImageLibrary.mockResolvedValue({ user: { id: "user_1", globalRole: "USER" } });
});

describe("house style", () => {
  it("wraps the typed description in the fixed style and bans text and people", () => {
    const prompt = buildHeaderPrompt("pine forest at dawn", "misty");
    expect(prompt).toContain("pine forest at dawn");
    expect(prompt).toMatch(/Photo-realistic/);
    expect(prompt).toMatch(/lower third/);
    expect(prompt).toMatch(/No text/);
  });

  it("rejects personal details and bad lengths", () => {
    expect(checkDescription("email me at jane@example.com").ok).toBe(false);
    expect(checkDescription("call (515) 555-0100 forest").ok).toBe(false);
    expect(checkDescription("see https://example.com/x").ok).toBe(false);
    expect(checkDescription("abc").ok).toBe(false);
    expect(checkDescription("x".repeat(301)).ok).toBe(false);
    expect(checkDescription("  pine   forest\nat dawn ")).toEqual({ ok: true, description: "pine forest at dawn" });
  });

  it("keeps 2 to 4 options and reads the month in conference time", () => {
    expect(clampOptionCount(1)).toBe(2);
    expect(clampOptionCount(9)).toBe(4);
    expect(clampOptionCount("x")).toBe(3);
    expect(usageMonthKey(new Date("2026-12-01T03:00:00Z"), "America/Chicago")).toBe("2026-11");
    expect(usageMonthKey(new Date("2026-12-01T07:00:00Z"), "America/Chicago")).toBe("2026-12");
  });
});

describe("finishHeaderImage", () => {
  it("makes an exact 1920 x 800 JPEG whose bottom edge is the dark navy", async () => {
    const source = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: "#ffffff" } }).png().toBuffer();
    const finished = await finishHeaderImage(source);
    const meta = await sharp(finished).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", HEADER_WIDTH, HEADER_HEIGHT]);
    const { data, info } = await sharp(finished).raw().toBuffer({ resolveWithObject: true });
    const pixel = (y: number) => [0, 1, 2].map((c) => data[(y * info.width + 100) * info.channels + c]);
    for (const [index, value] of [HEADER_NAVY.r, HEADER_NAVY.g, HEADER_NAVY.b].entries()) expect(Math.abs(pixel(HEADER_HEIGHT - 1)[index] - value)).toBeLessThanOrEqual(3);
    expect(pixel(10).every((value) => value > 240)).toBe(true);
    // Halfway down the fade is between white and navy.
    expect(pixel(Math.round(HEADER_HEIGHT * 0.83))[0]).toBeGreaterThan(40);
    expect(pixel(Math.round(HEADER_HEIGHT * 0.83))[0]).toBeLessThan(220);
  });
});

describe("OpenAI adapter", () => {
  const png = Buffer.from("png-bytes").toString("base64");
  const respond = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it("sends the key only in the authorization header, with the model and a supported size", async () => {
    const fetchImpl = respond(200, { data: [{ b64_json: png }, { b64_json: png }] });
    const images = await createOpenAiImageAdapter(fetchImpl as unknown as typeof fetch).generate({ apiKey: KEY, prompt: "a forest", count: 2 });
    expect(images).toHaveLength(2);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/images/generations");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(init.body as string)).toMatchObject({ model: OPENAI_IMAGE_MODEL, size: OPENAI_IMAGE_SIZE, n: 2 });
    expect(init.body as string).not.toContain(KEY);
  });

  it.each([
    [400, { error: { code: "content_policy_violation", message: "secret provider text" } }, "refused"],
    [401, { error: { code: "invalid_api_key" } }, "key-rejected"],
    [429, { error: { code: "rate_limit_exceeded" } }, "busy"],
    [500, {}, "unavailable"],
  ] as const)("maps status %i to a plain failure and never echoes provider text", async (status, body, kind) => {
    const adapter = createOpenAiImageAdapter(respond(status, body) as unknown as typeof fetch);
    const error = await adapter.generate({ apiKey: KEY, prompt: "a forest", count: 2 }).catch((caught) => caught);
    expect(error).toBeInstanceOf(ImageGenerationError);
    expect(error.kind).toBe(kind);
    expect(error.message).not.toContain("secret provider text");
    expect(error.message).not.toContain(KEY);
  });

  it("reports a timeout in plain words", async () => {
    const fetchImpl = vi.fn(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
    const error = await createOpenAiImageAdapter(fetchImpl as unknown as typeof fetch).generate({ apiKey: KEY, prompt: "a forest", count: 2 }).catch((c) => c);
    expect(error.kind).toBe("timeout");
  });
});

describe("generateHeaderOptions", () => {
  const base = { eventId: "event_1", actorUserId: "user_1", description: "pine forest at dawn", preset: "golden", count: 3 };

  it("returns finished 1920 x 800 options, audits the typed description and counts each image", async () => {
    const adapter = createFakeImageAdapter();
    setImageGenerationAdapterForTests(adapter);
    const result = await generateHeaderOptions(base);
    expect(result.options).toHaveLength(3);
    const first = Buffer.from(result.options[0].dataUrl.split(",")[1], "base64");
    expect(await sharp(first).metadata()).toMatchObject({ width: HEADER_WIDTH, height: HEADER_HEIGHT });
    expect(mocks.reserveImages).toHaveBeenCalledWith(3, undefined);
    expect(mocks.refundImages).not.toHaveBeenCalled();
    expect(adapter.calls[0].prompt).toContain("pine forest at dawn");
    // The record is written before generation and then settled to the number made.
    expect(mocks.reserveScopedImages.mock.invocationCallOrder[0]).toBeLessThan(mocks.settleScopeReservation.mock.invocationCallOrder[0]);
    const reserveInput = mocks.reserveScopedImages.mock.calls[0][0];
    expect(reserveInput).toMatchObject({ eventId: "event_1", actorUserId: "user_1", requested: 3 });
    expect(reserveInput.metadata).toMatchObject({ description: "pine forest at dawn", preset: "golden" });
    expect(mocks.settleScopeReservation).toHaveBeenCalledWith("audit_1", 3, expect.objectContaining({ description: "pine forest at dawn" }));
    expect(JSON.stringify(mocks.reserveScopedImages.mock.calls)).not.toContain(KEY);
  });

  it("does nothing without a key", async () => {
    mocks.readOpenAiKey.mockResolvedValue(null);
    const adapter = createFakeImageAdapter();
    setImageGenerationAdapterForTests(adapter);
    await expect(generateHeaderOptions(base)).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
    expect(adapter.calls).toHaveLength(0);
    expect(mocks.reserveImages).not.toHaveBeenCalled();
  });

  it("stops at the cap before calling the provider", async () => {
    mocks.reserveImages.mockResolvedValue({ ok: false, month: "2026-12", used: 19, cap: 20 });
    const adapter = createFakeImageAdapter();
    setImageGenerationAdapterForTests(adapter);
    const error = await generateHeaderOptions(base).catch((caught) => caught);
    expect(error).toBeInstanceOf(HeaderImageError);
    expect(error.code).toBe("CAP_REACHED");
    expect(error.message).toMatch(/Only 1 generated image left/);
    expect(adapter.calls).toHaveLength(0);
    expect(mocks.settleScopeReservation).toHaveBeenCalledWith("audit_1", 0, expect.anything());
  });

  it("refuses when the share cannot be recorded, before calling the provider", async () => {
    mocks.reserveScopedImages.mockRejectedValue(new Error("db down"));
    const adapter = createFakeImageAdapter();
    setImageGenerationAdapterForTests(adapter);
    await expect(generateHeaderOptions(base)).rejects.toThrow("db down");
    expect(mocks.reserveImages).not.toHaveBeenCalled();
    expect(adapter.calls).toHaveLength(0);
  });

  it("stops one editor at their own share before reserving anything", async () => {
    mocks.reserveScopedImages.mockResolvedValue({ ok: false, decision: { ok: false, scope: "user", limit: 8, left: 0, message: "You have used your share of 8 generated images this month." } });
    const adapter = createFakeImageAdapter();
    setImageGenerationAdapterForTests(adapter);
    const error = await generateHeaderOptions(base).catch((caught) => caught);
    expect(error).toBeInstanceOf(HeaderImageError);
    expect(error.code).toBe("CAP_REACHED");
    expect(error.message).toMatch(/your share/);
    expect(mocks.reserveImages).not.toHaveBeenCalled();
    expect(adapter.calls).toHaveLength(0);
  });

  it("gives the reservation back when the provider fails, with a plain message", async () => {
    setImageGenerationAdapterForTests(createFakeImageAdapter({ fail: "refused" }));
    const error = await generateHeaderOptions(base).catch((caught) => caught);
    expect(error.code).toBe("GENERATION_FAILED");
    expect(error.message).toMatch(/would not make a picture/);
    expect(mocks.refundImages).toHaveBeenCalledWith("2026-12", 3);
    expect(mocks.settleScopeReservation).toHaveBeenCalledWith("audit_1", 0, expect.anything());
  });

  it("counts only the pictures actually made", async () => {
    setImageGenerationAdapterForTests(createFakeImageAdapter({ returnCount: 2 }));
    const result = await generateHeaderOptions(base);
    expect(result.options).toHaveLength(2);
    expect(mocks.refundImages).toHaveBeenCalledWith("2026-12", 1);
    expect(result.usage.used).toBe(2);
  });

  it("refuses a description with personal details before anything is reserved", async () => {
    await expect(generateHeaderOptions({ ...base, description: "forest, call 515 555 0100" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(mocks.reserveImages).not.toHaveBeenCalled();
  });
});

describe("saveChosenHeaderImage", () => {
  it("saves only a 1920 x 800 JPEG, with the prompt and author, and rejects anything else", async () => {
    mocks.addGeneratedImageToLibrary.mockResolvedValue({ id: "img_9", created: true });
    const good = await finishHeaderImage(await sharp({ create: { width: 800, height: 600, channels: 3, background: "#336699" } }).png().toBuffer());
    const saved = await saveChosenHeaderImage({ eventId: "event_1", actorUserId: "user_1", description: "pine forest", preset: "natural", imageBase64: good.toString("base64") });
    expect(saved).toMatchObject({ imageId: "img_9", created: true });
    expect(mocks.addGeneratedImageToLibrary.mock.calls[0][1]).toMatchObject({ actorUserId: "user_1", prompt: "pine forest", style: "natural" });
    expect(mocks.writeAuditLog.mock.calls[0][0]).toMatchObject({ action: "EVENT_HEADER_IMAGE_GENERATED_SAVED", entityId: "img_9" });

    const small = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#336699" } }).jpeg().toBuffer();
    await expect(saveChosenHeaderImage({ eventId: "event_1", actorUserId: "user_1", description: "pine forest", preset: "natural", imageBase64: small.toString("base64") })).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    await expect(saveChosenHeaderImage({ eventId: "event_1", actorUserId: "user_1", description: "pine forest", preset: "natural", imageBase64: "not-an-image" })).rejects.toMatchObject({ code: "INVALID_IMAGE" });
  });
});

describe("button visibility", () => {
  it("is off without a key and on with one, and never carries the key", async () => {
    mocks.isOpenAiKeyConfigured.mockResolvedValue(false);
    expect((await getHeaderGeneratorStatus()).available).toBe(false);
    mocks.isOpenAiKeyConfigured.mockResolvedValue(true);
    const status = await getHeaderGeneratorStatus();
    expect(status).toMatchObject({ available: true, used: 4, cap: 20, remaining: 16 });
    expect(JSON.stringify(status)).not.toContain("sk-");
  });
});

describe("event routes: event editors only", () => {
  const denied = new AccessDeniedError("No access.", 403, "PERMISSION_DENIED");

  it("answer 403 and do no work when the viewer cannot configure the event", async () => {
    mocks.authorizeImageLibrary.mockRejectedValue(denied);
    const adapter = createFakeImageAdapter();
    setImageGenerationAdapterForTests(adapter);
    const base = "/api/events/event_1/image-library/generate";
    const responses = await Promise.all([
      statusRoute(new Request(`${origin}${base}`), ctx),
      generateRoute(post(base, { description: "pine forest", count: 2 }), ctx),
      saveRoute(post(`${base}/save`, {}), ctx),
    ]);
    expect(responses.map((response) => response.status)).toEqual([403, 403, 403]);
    expect(mocks.reserveImages).not.toHaveBeenCalled();
    expect(adapter.calls).toHaveLength(0);
  });

  it("answers an editor with the options, and a cap failure as 429 in plain words", async () => {
    setImageGenerationAdapterForTests(createFakeImageAdapter());
    const ok = await generateRoute(post("/api/events/event_1/image-library/generate", { description: "pine forest", preset: "natural", count: 2 }), ctx);
    expect(ok.status).toBe(200);
    expect((await ok.json()).options).toHaveLength(2);
    mocks.reserveImages.mockResolvedValue({ ok: false, month: "2026-12", used: 20, cap: 20 });
    const capped = await generateRoute(post("/api/events/event_1/image-library/generate", { description: "pine forest", count: 2 }), ctx);
    expect(capped.status).toBe(429);
    expect((await capped.json()).message).toMatch(/limit of 20/);
  });
});

describe("Platform settings route: system administrators only", () => {
  const put = (method: string, body?: unknown) => new Request(`${origin}/api/admin/platform-settings/ai-images`, { method, headers: { origin, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  it("refuses everyone who is not a system administrator", async () => {
    for (const session of [{ user: null }, { user: { id: "u", globalRole: "USER" } }, { user: { id: "u", globalRole: "STAFF" } }]) {
      mocks.getCurrentSession.mockResolvedValue(session);
      const responses = await Promise.all([adminPut(put("PUT", { key: KEY })), adminPatch(put("PATCH", { monthlyCap: 50 })), adminDelete(put("DELETE"))]);
      expect(responses.map((response) => response.status)).toEqual([403, 403, 403]);
    }
  });
});

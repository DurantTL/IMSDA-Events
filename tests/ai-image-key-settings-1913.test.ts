import { beforeEach, describe, expect, it, vi } from "vitest";

// #1913 part 2: the OpenAI key box. The key below is made up.
const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), writeAuditLog: vi.fn(), logWarn: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/lib/logger", () => ({ logWarn: mocks.logWarn, logError: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/secret-box", () => ({
  sealSecret: (value: string, purpose: string) => `sealed(${purpose}):${Buffer.from(value).toString("base64")}`,
  openSecret: (sealed: string) => Buffer.from(sealed.split(":")[1], "base64").toString(),
}));

import { checkApiKey, getAiImageSettingsView, readOpenAiKey, removeOpenAiKey, saveMonthlyCap, saveOpenAiKey, AiImageSettingsError } from "@/modules/image-generation/key-settings";

const KEY = "sk-test-0123456789abcdefghijkl";
type Row = Record<string, unknown>;

function database() {
  const row: Row = { updatedAt: new Date("2026-12-01T00:00:00Z"), aiHeaderMonthlyCap: 20 };
  const platformSettings = {
    findUnique: vi.fn(async () => ({ ...row })),
    upsert: vi.fn(async ({ update }: { update: Row }) => { Object.assign(row, update); }),
  };
  const client = { platformSettings, user: { findUnique: vi.fn(async () => ({ displayName: "Pat Admin" })) }, $transaction: async (fn: (tx: unknown) => unknown) => fn({ platformSettings }) };
  mocks.getPrisma.mockReturnValue(client);
  return row;
}

beforeEach(() => { vi.clearAllMocks(); });

describe("the OpenAI key box", () => {
  it("checks the shape of a key", () => {
    expect(checkApiKey(KEY).ok).toBe(true);
    expect(checkApiKey("hello world").ok).toBe(false);
    expect(checkApiKey("").ok).toBe(false);
  });

  it("stores the key sealed and never returns, logs or audits it", async () => {
    const row = database();
    await saveOpenAiKey(KEY, "admin_1", new Date("2026-12-08T12:00:00Z"));
    expect(String(row.sealedOpenAiKey)).toMatch(/^sealed\(openai-image-key\)/);
    expect(row.openAiKeyLast4).toBe(KEY.slice(-4));
    const view = await getAiImageSettingsView(3);
    expect(view).toMatchObject({ connected: true, last4: KEY.slice(-4), setByName: "Pat Admin", monthlyCap: 20, usedThisMonth: 3 });
    expect(JSON.stringify(view)).not.toContain(KEY);
    expect(JSON.stringify(view)).not.toContain("sealed");
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain(KEY);
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain(Buffer.from(KEY).toString("base64"));
    expect(await readOpenAiKey()).toBe(KEY);
  });

  it("removes the key, so the view says not connected", async () => {
    const row = database();
    await saveOpenAiKey(KEY, "admin_1");
    await removeOpenAiKey("admin_1");
    expect(row.sealedOpenAiKey).toBeNull();
    expect((await getAiImageSettingsView(0)).connected).toBe(false);
    expect(await readOpenAiKey()).toBeNull();
  });

  it("rejects a bad key and a bad cap, and saves a good cap", async () => {
    const row = database();
    await expect(saveOpenAiKey("nope", "admin_1")).rejects.toBeInstanceOf(AiImageSettingsError);
    await expect(saveMonthlyCap(-1, "admin_1")).rejects.toBeInstanceOf(AiImageSettingsError);
    await expect(saveMonthlyCap(1.5, "admin_1")).rejects.toBeInstanceOf(AiImageSettingsError);
    await expect(saveMonthlyCap(501, "admin_1")).rejects.toBeInstanceOf(AiImageSettingsError);
    await saveMonthlyCap(40, "admin_1");
    expect(row.aiHeaderMonthlyCap).toBe(40);
  });
});

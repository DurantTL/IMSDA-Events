import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logWarn } from "@/lib/logger";
import { openSecret, sealSecret } from "@/lib/secret-box";
import { writeAuditLog } from "@/modules/audit/audit-service";

/**
 * The OpenAI key for the AI header image generator (#1913 part 2), set on Platform settings by a system administrator.
 *
 * Handled like the Discord webhook: sealed at rest under its own purpose, opened only here to call the provider, and never
 * returned to a page, written to a log or put in an audit row. The page gets "connected", the last 4 characters, who set it
 * and when, plus the monthly cap.
 */

const SETTINGS_ID = "platform";
const SEAL_PURPOSE = "openai-image-key";
export const MAX_MONTHLY_CAP = 500;
export const DEFAULT_MONTHLY_CAP = 20;

export type AiImageSettingsView = {
  connected: boolean;
  last4: string | null;
  setAt: string | null;
  setByName: string | null;
  monthlyCap: number;
  usedThisMonth: number;
};

export class AiImageSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiImageSettingsError";
  }
}

export function checkApiKey(raw: unknown): { ok: true; key: string } | { ok: false; message: string } {
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!key) return { ok: false, message: "Paste the OpenAI key first." };
  if (!/^sk-[A-Za-z0-9_-]{16,300}$/.test(key)) {
    return { ok: false, message: "That does not look like an OpenAI key. It starts with sk- and has no spaces." };
  }
  return { ok: true, key };
}

/** Keeps the settings row's "Last changed" time where it was, as the Discord panel does. */
async function keepStamp(client: { platformSettings: { findUnique: (args: { where: { id: string }; select: { updatedAt: true } }) => Promise<{ updatedAt: Date } | null> } }) {
  const row = await client.platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { updatedAt: true } });
  return row ? { updatedAt: row.updatedAt } : {};
}

/** What the page is given. Built field by field, so the sealed value cannot ride along. */
export async function getAiImageSettingsView(usedThisMonth: number): Promise<AiImageSettingsView> {
  const row = await getPrisma().platformSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { sealedOpenAiKey: true, openAiKeyLast4: true, openAiKeySetAt: true, openAiKeySetByUserId: true, aiHeaderMonthlyCap: true },
  });
  const setBy = row?.openAiKeySetByUserId
    ? await getPrisma().user.findUnique({ where: { id: row.openAiKeySetByUserId }, select: { displayName: true } })
    : null;
  const connected = Boolean(row?.sealedOpenAiKey);
  return {
    connected,
    last4: connected ? row?.openAiKeyLast4 ?? null : null,
    setAt: connected ? row?.openAiKeySetAt?.toISOString() ?? null : null,
    setByName: connected ? setBy?.displayName ?? null : null,
    monthlyCap: row?.aiHeaderMonthlyCap ?? DEFAULT_MONTHLY_CAP,
    usedThisMonth,
  };
}

async function writeKeyColumns(data: Record<string, unknown>, actorUserId: string, action: string, summary: string) {
  await getPrisma().$transaction(async (tx) => {
    const stamp = await keepStamp(tx);
    await tx.platformSettings.upsert({
      where: { id: SETTINGS_ID },
      update: { ...data, ...stamp },
      create: { id: SETTINGS_ID, ...data },
    });
    await writeAuditLog({ actorUserId, action, entityType: "PlatformSettings", entityId: SETTINGS_ID, summary }, tx);
  });
}

export async function saveOpenAiKey(rawKey: unknown, actorUserId: string, now = new Date()) {
  const checked = checkApiKey(rawKey);
  if (!checked.ok) throw new AiImageSettingsError(checked.message);
  let sealed: string;
  try {
    sealed = sealSecret(checked.key, SEAL_PURPOSE);
  } catch {
    throw new AiImageSettingsError("The key could not be stored because the server's encryption key is not set up.");
  }
  await writeKeyColumns(
    { sealedOpenAiKey: sealed, openAiKeyLast4: checked.key.slice(-4), openAiKeySetAt: now, openAiKeySetByUserId: actorUserId },
    actorUserId,
    "AI_IMAGE_KEY_SET",
    "Set the key for the AI header image generator.",
  );
}

export async function removeOpenAiKey(actorUserId: string) {
  await writeKeyColumns(
    { sealedOpenAiKey: null, openAiKeyLast4: null, openAiKeySetAt: null, openAiKeySetByUserId: null },
    actorUserId,
    "AI_IMAGE_KEY_REMOVED",
    "Removed the key for the AI header image generator.",
  );
}

export async function saveMonthlyCap(rawCap: unknown, actorUserId: string) {
  if (typeof rawCap !== "number" || !Number.isInteger(rawCap) || rawCap < 0 || rawCap > MAX_MONTHLY_CAP) {
    throw new AiImageSettingsError(`Enter a whole number from 0 to ${MAX_MONTHLY_CAP}.`);
  }
  await getPrisma().$transaction(async (tx) => {
    const stamp = await keepStamp(tx);
    await tx.platformSettings.upsert({
      where: { id: SETTINGS_ID },
      update: { aiHeaderMonthlyCap: rawCap, ...stamp },
      create: { id: SETTINGS_ID, aiHeaderMonthlyCap: rawCap },
    });
    await writeAuditLog(
      { actorUserId, action: "AI_IMAGE_CAP_CHANGED", entityType: "PlatformSettings", entityId: SETTINGS_ID, summary: "Changed the monthly cap for AI header images.", metadata: { monthlyCap: rawCap } },
      tx,
    );
  });
}

/** The open key, or null when none is saved or it cannot be opened. Never throws; never logs the value. */
export async function readOpenAiKey(): Promise<string | null> {
  try {
    const row = await getPrisma().platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { sealedOpenAiKey: true } });
    return row?.sealedOpenAiKey ? openSecret(row.sealedOpenAiKey, SEAL_PURPOSE) : null;
  } catch (error) {
    logWarn("The image generator key could not be read.", { error: error instanceof Error ? error.name : typeof error });
    return null;
  }
}

/** Whether a key is saved, without opening it. */
export async function isOpenAiKeyConfigured(): Promise<boolean> {
  const row = await getPrisma().platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { sealedOpenAiKey: true } });
  return Boolean(row?.sealedOpenAiKey);
}

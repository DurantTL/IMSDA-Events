import "server-only";

import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";

const SETTINGS_ID = "platform";

/** Off unless the settings row plainly says on; a failed read counts as off. */
export async function isClubChatEnabled() {
  try {
    const row = await getPrisma().platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubChatEnabled: true } });
    return row?.clubChatEnabled === true;
  } catch (error) {
    logError("The club groups switch could not be read", error);
    return false;
  }
}

export async function getClubChatSwitch(): Promise<{ enabled: boolean; setAt: string | null }> {
  const row = await getPrisma().platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubChatEnabled: true, clubChatSetAt: true } });
  return { enabled: row?.clubChatEnabled === true, setAt: row?.clubChatSetAt?.toISOString() ?? null };
}

export async function setClubChatEnabled(enabled: boolean, actorUserId: string, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const before = await tx.platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubChatEnabled: true } });
    const values = { clubChatEnabled: enabled, clubChatSetAt: now, clubChatSetByUserId: actorUserId };
    await tx.platformSettings.upsert({ where: { id: SETTINGS_ID }, update: values, create: { id: SETTINGS_ID, ...values } });
    await writeAuditLog({
      actorUserId,
      action: "CLUB_CHAT_SWITCHED",
      entityType: "PlatformSettings",
      entityId: SETTINGS_ID,
      summary: `Turned club groups ${enabled ? "on" : "off"}.`,
      metadata: { before: before?.clubChatEnabled === true, after: enabled },
    }, tx);
  });
  return { enabled, setAt: now.toISOString() };
}

export async function getClubChatTeensSwitch(): Promise<{ teensEnabled: boolean }> {
  const row = await getPrisma().platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubChatTeensEnabled: true } });
  return { teensEnabled: row?.clubChatTeensEnabled === true };
}

export async function setClubChatTeensEnabled(teensEnabled: boolean, actorUserId: string, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const before = await tx.platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubChatTeensEnabled: true } });
    const values = { clubChatTeensEnabled: teensEnabled, clubChatTeensSetAt: now, clubChatTeensSetByUserId: actorUserId };
    await tx.platformSettings.upsert({ where: { id: SETTINGS_ID }, update: values, create: { id: SETTINGS_ID, ...values } });
    await writeAuditLog({
      actorUserId,
      action: "CLUB_CHAT_TEENS_SWITCHED",
      entityType: "PlatformSettings",
      entityId: SETTINGS_ID,
      summary: `Turned teens in club groups ${teensEnabled ? "on" : "off"}.`,
      metadata: { before: before?.clubChatTeensEnabled === true, after: teensEnabled },
    }, tx);
  });
  return { teensEnabled };
}

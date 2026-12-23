import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";

const SETTINGS_ID = "platform";

/** The switch as the admin page shows it. */
export async function getYouthAccountsSwitch(): Promise<{ enabled: boolean; setAt: string | null }> {
  const row = await getPrisma().platformSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { youthAccountsEnabled: true, youthAccountsSetAt: true },
  });
  return { enabled: row?.youthAccountsEnabled === true, setAt: row?.youthAccountsSetAt?.toISOString() ?? null };
}

/** The change and its audit row commit together, with old and new values. */
export async function setYouthAccountsEnabled(enabled: boolean, actorUserId: string, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const before = await tx.platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { youthAccountsEnabled: true } });
    const values = { youthAccountsEnabled: enabled, youthAccountsSetAt: now, youthAccountsSetByUserId: actorUserId };
    await tx.platformSettings.upsert({ where: { id: SETTINGS_ID }, update: values, create: { id: SETTINGS_ID, ...values } });
    await writeAuditLog({
      actorUserId,
      action: "YOUTH_ACCOUNTS_SWITCHED",
      entityType: "PlatformSettings",
      entityId: SETTINGS_ID,
      summary: `Turned youth accounts ${enabled ? "on" : "off"}.`,
      metadata: { before: before?.youthAccountsEnabled === true, after: enabled },
    }, tx);
  });
  return { enabled, setAt: now.toISOString() };
}

import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";

const SETTINGS_ID = "platform";

/** The union's copy switch (#2365) as the admin page shows it. */
export async function getUnionCopySwitch(): Promise<{ enabled: boolean; setAt: string | null }> {
  const row = await getPrisma().platformSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { unionCopyEnabled: true, unionCopySetAt: true },
  });
  return { enabled: row?.unionCopyEnabled === true, setAt: row?.unionCopySetAt?.toISOString() ?? null };
}

/**
 * The change and its audit row commit together. Turning the switch on brings any earlier Union Admin grant into effect,
 * so those people's open sessions end and their next sign-in goes through two-step sign-in, as a new grant does.
 */
export async function setUnionCopyEnabled(enabled: boolean, actorUserId: string, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const before = await tx.platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { unionCopyEnabled: true } });
    const values = { unionCopyEnabled: enabled, unionCopySetAt: now, unionCopySetByUserId: actorUserId };
    await tx.platformSettings.upsert({ where: { id: SETTINGS_ID }, update: values, create: { id: SETTINGS_ID, ...values } });
    if (enabled && before?.unionCopyEnabled !== true) {
      const holders = await tx.unionAdministratorGrant.findMany({ where: { revokedAt: null, userId: { not: actorUserId } }, select: { userId: true } });
      if (holders.length > 0) {
        await tx.userSession.updateMany({ where: { userId: { in: holders.map((holder) => holder.userId) }, revokedAt: null }, data: { revokedAt: now } });
      }
    }
    await writeAuditLog({
      actorUserId,
      action: "UNION_COPY_SWITCHED",
      entityType: "PlatformSettings",
      entityId: SETTINGS_ID,
      summary: `Turned the union's copy setting ${enabled ? "on" : "off"}.`,
      metadata: { before: before?.unionCopyEnabled === true, after: enabled },
    }, tx);
  });
  return { enabled, setAt: now.toISOString() };
}

import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";

const SETTINGS_ID = "platform";

/** The switch for one check across several registrations (#118). Off until a system administrator turns it on. */
export async function getSplitPaymentsSwitch(): Promise<{ enabled: boolean; setAt: string | null }> {
  const row = await getPrisma().platformSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { splitPaymentsEnabled: true, splitPaymentsSetAt: true },
  });
  return { enabled: row?.splitPaymentsEnabled === true, setAt: row?.splitPaymentsSetAt?.toISOString() ?? null };
}

/** The change and its audit row commit together, with old and new values. */
export async function setSplitPaymentsEnabled(enabled: boolean, actorUserId: string, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const before = await tx.platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { splitPaymentsEnabled: true } });
    const values = { splitPaymentsEnabled: enabled, splitPaymentsSetAt: now, splitPaymentsSetByUserId: actorUserId };
    await tx.platformSettings.upsert({ where: { id: SETTINGS_ID }, update: values, create: { id: SETTINGS_ID, ...values } });
    await writeAuditLog({
      actorUserId,
      action: "SPLIT_PAYMENTS_SWITCHED",
      entityType: "PlatformSettings",
      entityId: SETTINGS_ID,
      summary: `Turned one payment across several registrations ${enabled ? "on" : "off"}.`,
      metadata: { before: before?.splitPaymentsEnabled === true, after: enabled },
    }, tx);
  });
  return { enabled, setAt: now.toISOString() };
}

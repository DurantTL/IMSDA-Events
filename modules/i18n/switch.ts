import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";

const SETTINGS_ID = "platform";

/** The Spanish pages switch (#2057) as the admin page shows it. */
export async function getSpanishPagesSwitch(): Promise<{ enabled: boolean; setAt: string | null }> {
  const row = await getPrisma().platformSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { spanishPagesEnabled: true, spanishPagesSetAt: true },
  });
  return { enabled: row?.spanishPagesEnabled === true, setAt: row?.spanishPagesSetAt?.toISOString() ?? null };
}

/** The change and its audit row commit together, with old and new values. */
export async function setSpanishPagesEnabled(enabled: boolean, actorUserId: string, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const before = await tx.platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { spanishPagesEnabled: true } });
    const values = { spanishPagesEnabled: enabled, spanishPagesSetAt: now, spanishPagesSetByUserId: actorUserId };
    await tx.platformSettings.upsert({ where: { id: SETTINGS_ID }, update: values, create: { id: SETTINGS_ID, ...values } });
    await writeAuditLog({
      actorUserId,
      action: "SPANISH_PAGES_SWITCHED",
      entityType: "PlatformSettings",
      entityId: SETTINGS_ID,
      summary: `Turned Spanish pages ${enabled ? "on" : "off"}.`,
      metadata: { before: before?.spanishPagesEnabled === true, after: enabled },
    }, tx);
  });
  return { enabled, setAt: now.toISOString() };
}

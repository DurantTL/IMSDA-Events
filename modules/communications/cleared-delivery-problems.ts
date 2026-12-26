import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { normalizeSuppressionEmail } from "@/modules/communications/effective-delivery";

/**
 * Messages whose problem staff have already cleared: a system administrator re-enabled the address at or after the
 * bounce, spam mark or failure. A later problem counts again. A failed read clears nothing, so problems are never
 * hidden by an error.
 */
export async function loadClearedMessageIds(since?: Date): Promise<string[]> {
  try {
    const prisma = getPrisma();
    const reenabled = await prisma.emailAddressSuppression.findMany({
      where: { reenabledAt: since ? { gte: since } : { not: null } },
      select: { normalizedEmail: true, reenabledAt: true },
    });
    if (reenabled.length === 0) return [];
    const clearedAt = new Map(reenabled.map((row) => [row.normalizedEmail, row.reenabledAt as Date]));
    const messages = await prisma.messageOutbox.findMany({
      where: {
        AND: [
          { OR: [{ status: "FAILED" }, { providerDeliveryStatus: { in: ["BOUNCED", "COMPLAINED", "FAILED"] } }] },
          { OR: reenabled.map((row) => ({ recipientEmail: { equals: row.normalizedEmail, mode: "insensitive" as const } })) },
        ],
      },
      select: { id: true, recipientEmail: true, providerStatusAt: true, failedAt: true },
    });
    return messages.flatMap((message) => {
      const cleared = clearedAt.get(normalizeSuppressionEmail(message.recipientEmail));
      const at = message.providerStatusAt ?? message.failedAt;
      return cleared && at && at <= cleared ? [message.id] : [];
    });
  } catch (error) {
    logError("Reading cleared email problems failed", error);
    return [];
  }
}

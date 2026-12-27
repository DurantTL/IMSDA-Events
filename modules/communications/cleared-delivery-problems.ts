import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { RECIPIENT_PROBLEM_STATUSES } from "@/modules/communications/delivery-problems";
import { normalizeSuppressionEmail } from "@/modules/communications/effective-delivery";

/**
 * Recipient problems staff have already cleared: a bounce or spam mark reported at or before the time a system
 * administrator re-enabled the address. A send the app or provider could not make is never cleared this way. A new
 * bounce on a re-enabled address stops it again and drops that re-enable time, so the older ones count again too. A
 * failed read clears nothing, so problems are never hidden by an error.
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
        providerDeliveryStatus: { in: [...RECIPIENT_PROBLEM_STATUSES] },
        OR: reenabled.map((row) => ({ recipientEmail: { equals: row.normalizedEmail, mode: "insensitive" as const } })),
      },
      select: { id: true, recipientEmail: true, providerStatusAt: true },
    });
    return messages.flatMap((message) => {
      const cleared = clearedAt.get(normalizeSuppressionEmail(message.recipientEmail));
      return cleared && message.providerStatusAt && message.providerStatusAt <= cleared ? [message.id] : [];
    });
  } catch (error) {
    logError("Reading cleared email problems failed", error);
    return [];
  }
}

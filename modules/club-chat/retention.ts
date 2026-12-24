import "server-only";

import { getPrisma } from "@/lib/prisma";

/** Messages created before this are past their keep time. */
export function chatRetentionCutoff(now: Date) {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  return cutoff;
}

/**
 * Club group messages and their reports older than one year are erased (replies, reactions and reports go with their
 * message). A message with an open report waits: it is erased when staff close the last one. Run by the scheduled sweep,
 * whether or not club groups are on. Counts only.
 */
export async function deleteExpiredClubChatMessages(now = new Date()) {
  const where = { createdAt: { lt: chatRetentionCutoff(now) }, reports: { none: { status: "OPEN" as const } } };
  return getPrisma().$transaction(async (tx) => {
    const chatReports = await tx.clubChatReport.count({ where: { message: where } });
    const { count } = await tx.clubChatMessage.deleteMany({ where });
    return { chatMessages: count, chatReports };
  });
}

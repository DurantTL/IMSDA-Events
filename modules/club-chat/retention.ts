import "server-only";

import { getPrisma } from "@/lib/prisma";

/**
 * Club group messages and their reports older than one year are erased (replies, reactions and reports go with their
 * message). Run by the scheduled sweep, whether or not club groups are on. Counts only.
 */
export async function deleteExpiredClubChatMessages(now = new Date()) {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  const where = { createdAt: { lt: cutoff } };
  return getPrisma().$transaction(async (tx) => {
    const chatReports = await tx.clubChatReport.count({ where: { message: where } });
    const { count } = await tx.clubChatMessage.deleteMany({ where });
    return { chatMessages: count, chatReports };
  });
}

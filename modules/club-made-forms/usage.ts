import "server-only";

import { getPrisma } from "@/lib/prisma";

export type MadeFormUsageRows = {
  forms: { organizationId: string; createdAt: Date }[];
  replies: { organizationId: string; submittedAt: Date }[];
};

/**
 * Club portal usage (#1560): when each club made a form and when a reply came in, since a date. Ids and dates only;
 * no form titles, questions or answers leave this module.
 */
export async function listMadeFormUsage(organizationIds: readonly string[], since: Date): Promise<MadeFormUsageRows> {
  const prisma = getPrisma();
  const organizationId = { in: [...organizationIds] };
  const recent = { gte: since };
  const [forms, replies] = await Promise.all([
    prisma.clubMadeForm.findMany({ where: { organizationId, createdAt: recent }, select: { organizationId: true, createdAt: true } }),
    prisma.clubMadeFormReply.findMany({ where: { organizationId, submittedAt: recent }, select: { organizationId: true, submittedAt: true } }),
  ]);
  return { forms, replies };
}

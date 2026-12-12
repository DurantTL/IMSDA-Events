import type { PrismaClient } from "@prisma/client";

/**
 * Whether a queued message is still wanted at delivery (#1685): at least one youth behind the address must still be on an
 * active roster with direct contact Agreed. Read now, so a sweep retry after consent was removed sends nothing. Returns
 * null when it is still wanted, or a short note when it is not. A row with no recorded youth is not sent.
 */
export async function youthDirectorMessageConsentCheck(client: Pick<PrismaClient, "clubRosterMember">, metadata: unknown): Promise<string | null> {
  const ids = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? (metadata as Record<string, unknown>).rosterMemberIds : null;
  const memberIds = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
  if (memberIds.length > 0) {
    const held = await client.clubRosterMember.count({ where: { id: { in: memberIds }, status: "ACTIVE", directContact: "AGREED" } });
    if (held > 0) return null;
  }
  return "The family no longer agrees to direct contact by the youth director; the youth director message was not sent.";
}

import "server-only";

import { z } from "zod";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { CLUB_KINDS, type ClubKindValue } from "@/modules/organizations/club-kind";

/** "Which clubs can register" (#1517): one or both kinds, never none. */
export const clubKindsInputSchema = z.object({
  clubKinds: z.array(z.enum(CLUB_KINDS)).min(1, "Choose which clubs can register.").max(CLUB_KINDS.length),
});

export class ClubKindsSettingError extends Error {
  constructor(public readonly code: "EVENT_NOT_FOUND" | "NOT_A_CLUB_EVENT", message: string) {
    super(message);
    this.name = "ClubKindsSettingError";
  }
}

/**
 * Sets which kinds of club can register for a club event. The caller has checked CONFIGURE_EVENT. Audited with the old and
 * new kinds only. Registrations already made are never touched: those clubs keep viewing and amending them.
 */
export async function saveEventClubKinds(eventId: string, actorUserId: string, rawInput: unknown): Promise<ClubKindValue[]> {
  const chosen = clubKindsInputSchema.parse(rawInput).clubKinds;
  const next = CLUB_KINDS.filter((kind) => chosen.includes(kind));
  return getPrisma().$transaction(async (tx) => {
    const event = await tx.event.findUnique({ where: { id: eventId }, select: { audience: true, name: true, clubKinds: true } });
    if (!event) throw new ClubKindsSettingError("EVENT_NOT_FOUND", "That event could not be found.");
    if (event.audience !== "CLUB") throw new ClubKindsSettingError("NOT_A_CLUB_EVENT", "Which clubs can register is for club events.");
    if (event.clubKinds.length === next.length && next.every((kind) => event.clubKinds.includes(kind))) return next;
    await tx.event.update({ where: { id: eventId }, data: { clubKinds: next } });
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "EVENT_CLUB_KINDS_UPDATED",
      entityType: "Event",
      entityId: eventId,
      summary: `Changed which clubs can register for ${event.name}.`,
      metadata: { before: event.clubKinds, after: next },
    }, tx);
    return next;
  });
}

import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { consentTextIsPlaceholder } from "@/modules/profile-photos/member-photo-domain";

const SETTINGS_ID = "platform";

/** The switch as the admin page shows it (#1640). Off until a system administrator turns it on. */
export async function getClubMemberPhotosSwitch(): Promise<{ enabled: boolean; setAt: string | null }> {
  const row = await getPrisma().platformSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { clubMemberPhotosEnabled: true, clubMemberPhotosSetAt: true },
  });
  return { enabled: row?.clubMemberPhotosEnabled === true, setAt: row?.clubMemberPhotosSetAt?.toISOString() ?? null };
}

export const CLUB_MEMBER_PHOTOS_PLACEHOLDER_MESSAGE = "Director-added photos cannot be turned on until the conference approves the consent wording.";

export class ClubMemberPhotosSwitchError extends Error {
  constructor(public readonly code: "CONSENT_NOT_APPROVED", message: string) {
    super(message);
    this.name = "ClubMemberPhotosSwitchError";
  }
}

/**
 * Turns director-added member photos on or off. The change and its audit row commit together, with old and new values.
 * Turning on is refused while the consent wording is still a placeholder. While the switch is off, director-added photos
 * are hidden from view (they are kept, not deleted) and nobody can add one.
 */
export async function setClubMemberPhotosEnabled(enabled: boolean, actorUserId: string, now = new Date()): Promise<{ enabled: boolean; setAt: string }> {
  if (enabled && consentTextIsPlaceholder()) throw new ClubMemberPhotosSwitchError("CONSENT_NOT_APPROVED", CLUB_MEMBER_PHOTOS_PLACEHOLDER_MESSAGE);
  await getPrisma().$transaction(async (tx) => {
    const before = await tx.platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubMemberPhotosEnabled: true } });
    await tx.platformSettings.upsert({
      where: { id: SETTINGS_ID },
      update: { clubMemberPhotosEnabled: enabled, clubMemberPhotosSetAt: now, clubMemberPhotosSetByUserId: actorUserId },
      create: { id: SETTINGS_ID, clubMemberPhotosEnabled: enabled, clubMemberPhotosSetAt: now, clubMemberPhotosSetByUserId: actorUserId },
    });
    await writeAuditLog({
      actorUserId,
      action: "CLUB_MEMBER_PHOTOS_SWITCHED",
      entityType: "PlatformSettings",
      entityId: SETTINGS_ID,
      summary: `Turned director-added member photos ${enabled ? "on" : "off"}.`,
      metadata: { before: before?.clubMemberPhotosEnabled === true, after: enabled },
    }, tx);
  });
  return { enabled, setAt: now.toISOString() };
}

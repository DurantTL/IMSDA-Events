import "server-only";

import webpush from "web-push";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { openSecret, sealSecret } from "@/lib/secret-box";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { ClubChatError } from "@/modules/club-chat/errors";

/**
 * The club groups notification switch and its web push (VAPID) key pair. Alerts work only while both this and club
 * groups are on. The private key is sealed at rest, opened only to send, and never returned to a page or audited.
 */

const SETTINGS_ID = "platform";
const SEAL_PURPOSE = "club-chat-push-key";

/** False unless both switches plainly say on; a failed read counts as off. */
export async function isClubChatPushEnabled() {
  try {
    const row = await getPrisma().platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubChatEnabled: true, clubChatPushEnabled: true } });
    return row?.clubChatEnabled === true && row.clubChatPushEnabled === true;
  } catch (error) {
    logError("The club groups notification switch could not be read", error);
    return false;
  }
}

export async function getClubChatPushSwitch(): Promise<{ pushEnabled: boolean }> {
  const row = await getPrisma().platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubChatPushEnabled: true } });
  return { pushEnabled: row?.clubChatPushEnabled === true };
}

/** The public key browsers subscribe with, or null while alerts are off. */
export async function clubChatPushPublicKey() {
  if (!(await isClubChatPushEnabled())) return null;
  const row = await getPrisma().platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubChatPushPublicKey: true } });
  return row?.clubChatPushPublicKey ?? null;
}

export async function clubChatPushKeys() {
  const row = await getPrisma().platformSettings.findUnique({ where: { id: SETTINGS_ID }, select: { clubChatPushPublicKey: true, sealedClubChatPushPrivateKey: true } });
  if (!row?.clubChatPushPublicKey || !row.sealedClubChatPushPrivateKey) return null;
  return { publicKey: row.clubChatPushPublicKey, privateKey: openSecret(row.sealedClubChatPushPrivateKey, SEAL_PURPOSE) };
}

export async function setClubChatPushEnabled(pushEnabled: boolean, actorUserId: string, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const before = await tx.platformSettings.findUnique({
      where: { id: SETTINGS_ID },
      select: { clubChatPushEnabled: true, clubChatPushPublicKey: true, sealedClubChatPushPrivateKey: true },
    });
    let keys = {};
    // Made once and kept: a new pair would silently end every device's notifications.
    if (pushEnabled && !(before?.clubChatPushPublicKey && before.sealedClubChatPushPrivateKey)) {
      const pair = webpush.generateVAPIDKeys();
      let sealed: string;
      try {
        sealed = sealSecret(pair.privateKey, SEAL_PURPOSE);
      } catch {
        throw new ClubChatError("CONFLICT", "Notifications could not be turned on because the server's encryption key is not set up.");
      }
      keys = { clubChatPushPublicKey: pair.publicKey, sealedClubChatPushPrivateKey: sealed };
    }
    const values = { clubChatPushEnabled: pushEnabled, clubChatPushSetAt: now, clubChatPushSetByUserId: actorUserId, ...keys };
    await tx.platformSettings.upsert({ where: { id: SETTINGS_ID }, update: values, create: { id: SETTINGS_ID, ...values } });
    await writeAuditLog({
      actorUserId,
      action: "CLUB_CHAT_PUSH_SWITCHED",
      entityType: "PlatformSettings",
      entityId: SETTINGS_ID,
      summary: `Turned club group notifications ${pushEnabled ? "on" : "off"}.`,
      metadata: { before: before?.clubChatPushEnabled === true, after: pushEnabled },
    }, tx);
  });
  return { pushEnabled };
}

import "server-only";

import { randomInt } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { openData, SecretBoxError, sealData } from "@/lib/secret-box";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { certificateQr } from "@/modules/club-certificates/qr";
import { requireClubEventForClub, type ClubRegistrationActor } from "@/modules/club-registrations/repository";
import { formatRegistrationKey, KEY_ALPHABET, KEY_LENGTH } from "@/modules/parent-signups/domain";

/** The director's switch for one club on one event (#485): off until turned on, with its own link and key. */

const LINK_PURPOSE = "parent-signup:link";
const KEY_PURPOSE = "parent-signup:key";

export function parentSignupPath(token: string) {
  return `/parent-signup/${encodeURIComponent(token)}`;
}

function newRegistrationKey() {
  return Array.from({ length: KEY_LENGTH }, () => KEY_ALPHABET[randomInt(KEY_ALPHABET.length)]).join("");
}

export type ParentIntakeView =
  | { enabled: false }
  | { enabled: true; unreadable: true }
  | { enabled: true; unreadable: false; url: string; key: string; qr: { size: number; path: string } };

/** What the director sees. Only for a club event the club may use; anything else is "event not found". */
export async function getParentIntakeView(organizationId: string, eventId: string): Promise<ParentIntakeView> {
  await requireClubEventForClub(organizationId, eventId);
  const intake = await getPrisma().clubParentIntake.findUnique({ where: { eventId_organizationId: { eventId, organizationId } } });
  if (!intake?.enabled || !intake.sealedToken || !intake.sealedKey) return { enabled: false };
  try {
    const url = new URL(parentSignupPath(openData(intake.sealedToken, LINK_PURPOSE)), getServerEnv().APP_BASE_URL).toString();
    return { enabled: true, unreadable: false, url, key: formatRegistrationKey(openData(intake.sealedKey, KEY_PURPOSE)), qr: certificateQr(url) };
  } catch (error) {
    if (error instanceof SecretBoxError) return { enabled: true, unreadable: true };
    throw error;
  }
}

/**
 * Turns sign-up on or off, or makes a new link and key. Turning it off or making a new pair stops the old link and key
 * at once. Submissions already received stay in the queue.
 */
export async function setParentIntake(organizationId: string, eventId: string, actor: ClubRegistrationActor, action: "ENABLE" | "DISABLE" | "NEW_LINK") {
  await requireClubEventForClub(organizationId, eventId);
  const who = "accountId" in actor
    ? { updatedByAccountId: actor.accountId, updatedByUserId: null }
    : { updatedByAccountId: null, updatedByUserId: actor.userId };
  const where = { eventId_organizationId: { eventId, organizationId } };
  await getPrisma().$transaction(async (tx) => {
    const current = await tx.clubParentIntake.findUnique({ where, select: { enabled: true } });
    // Turning on what is already on keeps the link people have.
    if (action === "ENABLE" && current?.enabled) return;
    let data;
    if (action === "DISABLE") {
      data = { enabled: false, tokenHash: null, sealedToken: null, sealedKey: null, ...who };
    } else {
      const token = createOpaqueToken();
      data = { enabled: true, tokenHash: hashOpaqueToken(token), sealedToken: sealData(token, LINK_PURPOSE), sealedKey: sealData(newRegistrationKey(), KEY_PURPOSE), ...who };
    }
    const intake = await tx.clubParentIntake.upsert({ where, create: { eventId, organizationId, ...data }, update: data, select: { id: true } });
    // Turning sign-up off, or replacing the link and key, stops the completion invitations too.
    await tx.clubParentInvitation.updateMany({
      where: { intakeId: intake.id, status: { in: ["INVITED", "OPENED"] } },
      data: { status: "REVOKED", closedAt: new Date() },
    });
    await writeAuditLog({
      eventId,
      ...("userId" in actor ? { actorUserId: actor.userId } : {}),
      action: action === "DISABLE" ? "PARENT_SIGNUP_DISABLED" : action === "ENABLE" ? "PARENT_SIGNUP_ENABLED" : "PARENT_SIGNUP_LINK_REPLACED",
      entityType: "ClubParentIntake",
      entityId: intake.id,
      summary: action === "DISABLE" ? "Turned off parent sign-up for a club." : action === "ENABLE" ? "Turned on parent sign-up for a club." : "Made a new parent sign-up link and key.",
      metadata: { organizationId, ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : {}) },
    }, tx);
  });
  return getParentIntakeView(organizationId, eventId);
}

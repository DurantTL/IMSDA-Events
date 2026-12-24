import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { DEFAULT_AGREEMENT, DEFAULT_APPEAL_TEXT, type SaveAgreement } from "@/modules/club-chat/domain";
import { ClubChatError } from "@/modules/club-chat/errors";

/** The usage agreement and the appeal text. Saving new agreement wording asks every member to accept again. */

export type ChatAgreement = { version: number; body: string; appealText: string };

export async function currentAgreement(): Promise<ChatAgreement> {
  const prisma = getPrisma();
  const [saved, settings] = await Promise.all([
    prisma.clubChatAgreement.findFirst({ orderBy: { version: "desc" }, select: { version: true, body: true } }),
    prisma.platformSettings.findUnique({ where: { id: "platform" }, select: { clubChatAppealText: true } }),
  ]);
  return { version: saved?.version ?? 1, body: saved?.body ?? DEFAULT_AGREEMENT, appealText: settings?.clubChatAppealText ?? DEFAULT_APPEAL_TEXT };
}

export async function hasAcceptedAgreement(accountId: string) {
  const { version } = await currentAgreement();
  return Boolean(await getPrisma().clubChatAgreementAcceptance.findUnique({ where: { accountId_version: { accountId, version } }, select: { id: true } }));
}

/** Records that the account accepted the version it was shown. Refused when the text has since changed. */
export async function recordAcceptance(accountId: string, version: number) {
  if (version !== (await currentAgreement()).version) throw new ClubChatError("CONFLICT", "The agreement has changed. Read it again.");
  const key = { accountId, version };
  await getPrisma().clubChatAgreementAcceptance.upsert({ where: { accountId_version: key }, update: {}, create: key });
}

const changedElsewhere = () => new ClubChatError("CONFLICT", "Someone else changed the agreement or appeal text. Reload and try again.");

export async function saveAgreement(input: SaveAgreement, actorUserId: string) {
  const current = await currentAgreement();
  if (input.version !== current.version || input.baseAppealText !== current.appealText) throw changedElsewhere();
  const version = input.body === current.body ? current.version : current.version + 1;
  try {
    await getPrisma().$transaction(async (tx) => {
      // The version is the key: of two new wordings at once, the second fails.
      if (version !== current.version) await tx.clubChatAgreement.create({ data: { version, body: input.body, createdByUserId: actorUserId } });
      // The appeal text is written only over the value just compared.
      await tx.platformSettings.createMany({ data: [{ id: "platform" }], skipDuplicates: true });
      const stored = await tx.platformSettings.findUnique({ where: { id: "platform" }, select: { clubChatAppealText: true } });
      const storedText = stored?.clubChatAppealText ?? null;
      if ((storedText ?? DEFAULT_APPEAL_TEXT) !== input.baseAppealText) throw changedElsewhere();
      const written = await tx.platformSettings.updateMany({ where: { id: "platform", clubChatAppealText: storedText }, data: { clubChatAppealText: input.appealText } });
      if (written.count === 0) throw changedElsewhere();
      await writeAuditLog({
        actorUserId,
        action: "CLUB_CHAT_AGREEMENT_SAVED",
        entityType: "PlatformSettings",
        entityId: "platform",
        summary: "Saved the club groups agreement and appeal text.",
        metadata: { version, newVersion: version !== current.version },
      }, tx);
    });
  } catch (error) {
    if ((error as { code?: unknown }).code === "P2002") throw changedElsewhere();
    throw error;
  }
  return { version, body: input.body, appealText: input.appealText };
}

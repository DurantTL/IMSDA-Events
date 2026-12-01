import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { carriedLookFrom, type CarriedLook, type SourceRegistrationLook } from "./carry";

type Client = Prisma.TransactionClient | PrismaClient;

/** The event's published look for a template or clone: configuration only, never an unpublished draft or an archived version. */
export async function loadPublishedLookForCarry(db: Client, eventId: string): Promise<SourceRegistrationLook | null> {
  const [row, event] = await Promise.all([
    db.registrationThemeVersion.findFirst({ where: { eventId, status: "PUBLISHED" }, select: { tokens: true, logoAssetId: true, heroAssetId: true } }),
    db.event.findUnique({ where: { id: eventId }, select: { clubEmailsUseRegistrationLook: true } }),
  ]);
  if (!row) return null;
  return carriedLookFrom({ ...row, clubEmailsUseRegistrationLook: event?.clubEmailsUseRegistrationLook === true });
}

/**
 * Gives a new event its carried look as version 1, a DRAFT with no images. Idempotent: an event that already has any look
 * version is left alone, so a repeated run never makes a second one. Returns whether a draft was made.
 */
export async function createDraftLookFromCarry(tx: Prisma.TransactionClient, eventId: string, look: CarriedLook, actorUserId: string | null): Promise<boolean> {
  const existing = await tx.registrationThemeVersion.findFirst({ where: { eventId }, select: { id: true } });
  if (existing) return false;
  await tx.registrationThemeVersion.create({
    data: { eventId, versionNumber: 1, status: "DRAFT", tokens: look.tokens, createdByUserId: actorUserId },
  });
  if (look.clubEmailsUseRegistrationLook) {
    await tx.event.update({ where: { id: eventId }, data: { clubEmailsUseRegistrationLook: true } });
  }
  return true;
}

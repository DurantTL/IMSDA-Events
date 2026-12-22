import "server-only";

import { randomBytes } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { EXHIBITOR_MODULE_KEY, exhibitorInputSchema, exhibitorUpdateSchema } from "@/modules/exhibitor-leads/domain";
import { ExhibitorError } from "@/modules/exhibitor-leads/errors";

/** Staff setup of exhibitors (#87). Staff see how many people shared, never who: no query here selects a shared value. */

export const newBoothToken = () => randomBytes(24).toString("base64url");

export async function requireExhibitorModuleOn(eventId: string) {
  if (!await isModuleEnabled(eventId, EXHIBITOR_MODULE_KEY)) throw new ExhibitorError("UNAVAILABLE", "Exhibitor lead capture is off for this event.");
}

export async function listStaffExhibitors(eventId: string) {
  await requireExhibitorModuleOn(eventId);
  const rows = await getPrisma().exhibitor.findMany({
    where: { eventId },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true, name: true, isActive: true, linkActive: true, boothToken: true,
      contacts: { orderBy: { email: "asc" }, select: { email: true } },
      _count: { select: { leads: { where: { withdrawnAt: null } } } },
    },
  });
  return rows.map(({ contacts, _count, ...row }) => ({ ...row, contactEmails: contacts.map((contact) => contact.email), shareCount: _count.leads }));
}

export async function createExhibitor(eventId: string, actorUserId: string, raw: unknown) {
  await requireExhibitorModuleOn(eventId);
  const input = exhibitorInputSchema.parse(raw);
  return getPrisma().$transaction(async (tx) => {
    const exhibitor = await tx.exhibitor.create({
      data: { eventId, name: input.name, boothToken: newBoothToken(), contacts: { create: input.contactEmails.map((email) => ({ email })) } },
      select: { id: true },
    });
    await writeAuditLog({
      eventId, actorUserId, action: "EXHIBITOR_CREATED", entityType: "Exhibitor", entityId: exhibitor.id,
      summary: "Added an exhibitor.", metadata: { contactCount: input.contactEmails.length },
    }, tx);
    return exhibitor;
  });
}

export async function updateExhibitor(eventId: string, exhibitorId: string, actorUserId: string, raw: unknown) {
  await requireExhibitorModuleOn(eventId);
  const input = exhibitorUpdateSchema.parse(raw);
  await getPrisma().$transaction(async (tx) => {
    const found = await tx.exhibitor.findFirst({ where: { id: exhibitorId, eventId }, select: { id: true } });
    if (!found) throw new ExhibitorError("NOT_FOUND", "That exhibitor was not found.");
    await tx.exhibitor.update({
      where: { id: found.id },
      data: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
        ...(input.linkActive === undefined ? {} : { linkActive: input.linkActive }),
        ...(input.newLink ? { boothToken: newBoothToken() } : {}),
      },
    });
    if (input.contactEmails) {
      await tx.exhibitorContact.deleteMany({ where: { exhibitorId: found.id, email: { notIn: input.contactEmails } } });
      await tx.exhibitorContact.createMany({ data: input.contactEmails.map((email) => ({ exhibitorId: found.id, email })), skipDuplicates: true });
    }
    await writeAuditLog({
      eventId, actorUserId, action: "EXHIBITOR_UPDATED", entityType: "Exhibitor", entityId: found.id,
      summary: "Changed an exhibitor.",
      metadata: {
        changed: Object.keys(input),
        ...(input.contactEmails ? { contactCount: input.contactEmails.length } : {}),
        ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
        ...(input.linkActive === undefined ? {} : { linkActive: input.linkActive }),
      },
    }, tx);
  });
}

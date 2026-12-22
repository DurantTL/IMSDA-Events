import "server-only";

import { randomBytes } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { EXHIBITOR_MODULE_KEY, exhibitorInputSchema, exhibitorUpdateSchema } from "@/modules/exhibitor-leads/domain";
import { ExhibitorError } from "@/modules/exhibitor-leads/errors";

/** Staff setup of exhibitors (#87). Staff see how many people shared, never who: no query here selects a shared value. */

export const newBoothToken = () => randomBytes(24).toString("base64url");

const includesAddress = (contacts: ReadonlyArray<{ email: string }>, address: string | null | undefined) =>
  contacts.some((contact) => contact.email === address?.trim().toLowerCase());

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
    const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { email: true } });
    const exhibitor = await tx.exhibitor.create({
      data: { eventId, name: input.name, boothToken: newBoothToken(), contacts: { create: input.contactEmails.map((email) => ({ email })) } },
      select: { id: true, contacts: { select: { id: true, email: true } } },
    });
    await writeAuditLog({
      eventId, actorUserId, action: "EXHIBITOR_CREATED", entityType: "Exhibitor", entityId: exhibitor.id,
      summary: "Added an exhibitor.", metadata: {
        contactCount: input.contactEmails.length,
        addedContactIds: exhibitor.contacts.map((contact) => contact.id),
        actorAddedSelf: includesAddress(exhibitor.contacts, actor?.email),
      },
    }, tx);
    return { id: exhibitor.id };
  });
}

export async function updateExhibitor(eventId: string, exhibitorId: string, actorUserId: string, raw: unknown) {
  await requireExhibitorModuleOn(eventId);
  const input = exhibitorUpdateSchema.parse(raw);
  await getPrisma().$transaction(async (tx) => {
    // A first share holds this row too, so the count below can't miss one in progress.
    await tx.$queryRaw`SELECT "id" FROM "Exhibitor" WHERE "id" = ${exhibitorId} AND "eventId" = ${eventId} FOR UPDATE`;
    const found = await tx.exhibitor.findFirst({
      where: { id: exhibitorId, eventId },
      select: { id: true, name: true, contacts: { select: { id: true, email: true } }, _count: { select: { leads: { where: { withdrawnAt: null } } } } },
    });
    if (!found) throw new ExhibitorError("NOT_FOUND", "That exhibitor was not found.");
    // People shared their card with the exhibitor of this name.
    if (input.name !== undefined && input.name !== found.name && found._count.leads > 0) {
      throw new ExhibitorError("CONFLICT", "People have shared their cards with this exhibitor, so the name can't change. Add a new exhibitor instead.");
    }
    await tx.exhibitor.update({
      where: { id: found.id },
      data: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
        ...(input.linkActive === undefined ? {} : { linkActive: input.linkActive }),
        ...(input.newLink ? { boothToken: newBoothToken() } : {}),
      },
    });
    let contactChanges: { addedContactIds: string[]; removedContactIds: string[]; actorAddedSelf: boolean } | null = null;
    if (input.contactEmails) {
      await tx.exhibitorContact.deleteMany({ where: { exhibitorId: found.id, email: { notIn: input.contactEmails } } });
      await tx.exhibitorContact.createMany({ data: input.contactEmails.map((email) => ({ exhibitorId: found.id, email })), skipDuplicates: true });
      const before = new Set(found.contacts.map((contact) => contact.id));
      const after = await tx.exhibitorContact.findMany({ where: { exhibitorId: found.id }, select: { id: true, email: true } });
      const added = after.filter((contact) => !before.has(contact.id));
      const kept = new Set(after.map((contact) => contact.id));
      const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { email: true } });
      contactChanges = {
        addedContactIds: added.map((contact) => contact.id),
        removedContactIds: [...before].filter((id) => !kept.has(id)),
        actorAddedSelf: includesAddress(added, actor?.email),
      };
    }
    await writeAuditLog({
      eventId, actorUserId, action: "EXHIBITOR_UPDATED", entityType: "Exhibitor", entityId: found.id,
      summary: "Changed an exhibitor.",
      metadata: {
        changed: Object.keys(input),
        ...(input.contactEmails ? { contactCount: input.contactEmails.length, ...contactChanges } : {}),
        ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
        ...(input.linkActive === undefined ? {} : { linkActive: input.linkActive }),
      },
    }, tx);
  });
}

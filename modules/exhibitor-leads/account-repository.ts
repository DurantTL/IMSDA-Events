import "server-only";

import { EVENT_ARCHIVED_SELF_SERVICE_MESSAGE, isArchivedReadOnly } from "@/modules/events/archived-read-only";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { phoneToStore } from "@/lib/field-validation";
import { effectiveEventEnd, eventEndSelect } from "@/modules/attendee-event-retention/event-end";
import { sharedCardCutoff } from "@/modules/attendee-event-retention/periods";
import { findAdultSelfAtEvent } from "@/modules/event-adults/repository";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { CLEARED_LEAD_VALUES } from "@/modules/exhibitor-leads/anonymize";
import { BOOTH_UNAVAILABLE_MESSAGE, boothTokenSchema, EXHIBITOR_MODULE_KEY, followUpInputSchema, leadsCsv, SHARE_REFUSED_MESSAGE, shareInputSchema, withdrawInputSchema, type FollowUpStatus, type LeadExportRow } from "@/modules/exhibitor-leads/domain";
import { ExhibitorError } from "@/modules/exhibitor-leads/errors";
import { lockExhibitorShareAccounts } from "@/modules/exhibitor-leads/locks";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";

/**
 * The attendee-account side of exhibitor lead capture (#87): the booth link, the person's own shares, and an
 * exhibitor contact's view. Every read and write is scoped by the signed-in account (its id, or its verified email
 * for an exhibitor), and every one requires the event's module to be on, except
 * seeing and taking back one's own shared cards, which must work even after the module is turned off. No name, email or note is logged or audited.
 */

type Account = { id: string; verifiedEmail: string; displayName: string };

const moduleOn = { modules: { some: { moduleKey: EXHIBITOR_MODULE_KEY } } } as const;

/** Exhibitors this verified email may see: active, listing the email, at an event with the module on. */
function ownExhibitors(verifiedEmail: string) {
  return { isActive: true, contacts: { some: { email: verifiedEmail.trim().toLowerCase() } }, event: moduleOn };
}

async function liveBooth(token: string, client: Prisma.TransactionClient = getPrisma()) {
  if (!boothTokenSchema.safeParse(token).success) return null;
  const booth = await client.exhibitor.findFirst({
    where: { boothToken: token, isActive: true, linkActive: true, event: moduleOn },
    select: { id: true, name: true, eventId: true, event: { select: { name: true, archivedAt: true, isBillingContainer: true, ...eventEndSelect } } },
  });
  // Closed once shared cards for the event are due for deletion.
  return booth && effectiveEventEnd(booth.event) > sharedCardCutoff(new Date()) ? booth : null;
}

async function accountCard(accountId: string, verifiedEmail: string, displayName: string, client: Prisma.TransactionClient = getPrisma()) {
  const row = await client.attendeeAccount.findUnique({ where: { id: accountId }, select: { firstName: true, lastName: true, phone: true } });
  const saved = [row?.firstName, row?.lastName].map((part) => part?.trim()).filter(Boolean).join(" ");
  return { name: saved || displayName.trim(), email: verifiedEmail, phone: row?.phone ?? "" };
}

/** What the booth page shows: the exhibitor, whether this person may share, exactly what would be shared, and any share already made. */
export async function loadBooth(account: Account, token: string) {
  const booth = await liveBooth(token);
  if (!booth || isArchivedReadOnly(booth.event)) return null;
  const [self, card, lead] = await Promise.all([
    findAdultSelfAtEvent(getPrisma(), account, booth.eventId),
    accountCard(account.id, account.verifiedEmail, account.displayName),
    getPrisma().exhibitorLead.findUnique({
      where: { exhibitorId_attendeeAccountId: { exhibitorId: booth.id, attendeeAccountId: account.id } },
      select: { id: true, withdrawnAt: true, sharedName: true, sharedEmail: true, sharedPhone: true, sharedChurch: true },
    }),
  ]);
  return {
    exhibitorName: booth.name,
    eventName: booth.event.name,
    canShare: self !== null,
    card,
    shared: lead && !lead.withdrawnAt ? { leadId: lead.id, name: lead.sharedName ?? "", email: lead.sharedEmail ?? "", phone: lead.sharedPhone ?? "", church: lead.sharedChurch ?? "" } : null,
  };
}

/** Records the person's choice to share. The adult check runs again here; the page's answer is never trusted. */
export async function shareContactCard(account: Account, raw: unknown) {
  const input = shareInputSchema.parse(raw);
  const phone = input.phone ? phoneToStore(["phone"], input.phone, "") : "";
  await getPrisma().$transaction(async (tx) => {
    // Everything this decides on is read after the locks.
    await lockExhibitorShareAccounts(tx, [account.id]);
    // Held to the end: a rename or a switched-off link waits (a rename is then refused).
    await tx.$queryRaw`SELECT "id" FROM "Exhibitor" WHERE "boothToken" = ${input.token} FOR SHARE`;
    const booth = await liveBooth(input.token, tx);
    if (!booth) throw new ExhibitorError("UNAVAILABLE", BOOTH_UNAVAILABLE_MESSAGE);
    if (isArchivedReadOnly(booth.event)) throw new ExhibitorError("UNAVAILABLE", EVENT_ARCHIVED_SELF_SERVICE_MESSAGE);
    const self = await findAdultSelfAtEvent(tx, account, booth.eventId);
    if (!self) throw new ExhibitorError("NOT_ELIGIBLE", SHARE_REFUSED_MESSAGE);
    const card = await accountCard(account.id, account.verifiedEmail, account.displayName, tx);
    const values = {
      personId: self.personId,
      sharedName: card.name,
      sharedEmail: card.email,
      sharedPhone: phone || null,
      sharedChurch: input.church || null,
    };
    // A withdrawal and a share of the same card take turns.
    await tx.$queryRaw`SELECT "id" FROM "ExhibitorLead" WHERE "exhibitorId" = ${booth.id} AND "attendeeAccountId" = ${account.id} FOR UPDATE`;
    const where = { exhibitorId_attendeeAccountId: { exhibitorId: booth.id, attendeeAccountId: account.id } };
    const existing = await tx.exhibitorLead.findUnique({ where, select: { withdrawnAt: true, sharedName: true, sharedEmail: true, sharedPhone: true, sharedChurch: true } });
    const changed = !existing || existing.withdrawnAt !== null
      || (["sharedName", "sharedEmail", "sharedPhone", "sharedChurch"] as const).some((field) => existing[field] !== values[field]);
    const lead = await tx.exhibitorLead.upsert({
      where,
      create: { exhibitorId: booth.id, eventId: booth.eventId, attendeeAccountId: account.id, consentedAt: new Date(), ...values },
      // The consent time is when what is shared last changed. Changing a live share keeps the exhibitor's follow-up.
      update: { ...values, ...(changed ? { consentedAt: new Date(), withdrawnAt: null } : {}) },
      select: { id: true },
    });
    await writeAuditLog({
      eventId: booth.eventId,
      action: "EXHIBITOR_LEAD_SHARED",
      entityType: "ExhibitorLead",
      entityId: lead.id,
      summary: "An attendee chose to share their contact card with an exhibitor.",
      metadata: { attendeeAccountId: account.id, exhibitorId: booth.id, sharedPhone: Boolean(phone), sharedChurch: Boolean(input.church) },
    }, tx);
  });
}

/** Takes a share back: the exhibitor stops seeing it and the stored values are cleared. Only the person's own share. */
export async function withdrawShare(account: Account, raw: unknown) {
  const { leadId } = withdrawInputSchema.parse(raw);
  await getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ExhibitorLead" WHERE "id" = ${leadId} AND "attendeeAccountId" = ${account.id} FOR UPDATE`;
    const lead = await tx.exhibitorLead.findFirst({
      where: { id: leadId, attendeeAccountId: account.id, withdrawnAt: null },
      select: { id: true, eventId: true, exhibitorId: true },
    });
    if (!lead) throw new ExhibitorError("NOT_FOUND", "That share was not found.");
    await tx.exhibitorLead.update({ where: { id: lead.id }, data: { ...CLEARED_LEAD_VALUES, withdrawnAt: new Date() } });
    await writeAuditLog({
      eventId: lead.eventId,
      action: "EXHIBITOR_LEAD_WITHDRAWN",
      entityType: "ExhibitorLead",
      entityId: lead.id,
      summary: "An attendee withdrew a contact card shared with an exhibitor.",
      metadata: { attendeeAccountId: account.id, exhibitorId: lead.exhibitorId },
    }, tx);
  });
}

export async function listOwnShares(account: Account) {
  const rows = await getPrisma().exhibitorLead.findMany({
    where: { attendeeAccountId: account.id, withdrawnAt: null },
    orderBy: [{ consentedAt: "desc" }, { id: "asc" }],
    select: {
      id: true, consentedAt: true, sharedName: true, sharedEmail: true, sharedPhone: true, sharedChurch: true,
      exhibitor: { select: { name: true } },
      event: { select: { name: true } },
    },
  });
  return rows.map((row) => ({
    leadId: row.id,
    exhibitorName: row.exhibitor.name,
    eventName: row.event.name,
    sharedOn: formatInConferenceTime(row.consentedAt, { dateStyle: "medium" }),
    shared: [row.sharedName, row.sharedEmail, row.sharedPhone, row.sharedChurch].filter((value): value is string => Boolean(value)),
  }));
}

/** Which of the two exhibitor tabs this account gets. */
export async function exhibitorNavFlags(account: { id: string; verifiedEmail: string }) {
  const [booth, share] = await Promise.all([
    getPrisma().exhibitor.findFirst({ where: ownExhibitors(account.verifiedEmail), select: { id: true } }),
    getPrisma().exhibitorLead.findFirst({ where: { attendeeAccountId: account.id, withdrawnAt: null }, select: { id: true } }),
  ]);
  return { boothLeads: booth !== null, sharedContacts: share !== null };
}

/** The signed-in contact's own exhibitors and their live leads. Another exhibitor's data can't be asked for: nothing here takes an id. */
export async function listExhibitorLeads(account: { verifiedEmail: string }) {
  const exhibitors = await getPrisma().exhibitor.findMany({
    where: ownExhibitors(account.verifiedEmail),
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      event: { select: { name: true } },
      leads: {
        where: { withdrawnAt: null },
        orderBy: [{ consentedAt: "desc" }, { id: "asc" }],
        select: { id: true, consentedAt: true, sharedName: true, sharedEmail: true, sharedPhone: true, sharedChurch: true, followUpStatus: true, followUpNote: true },
      },
    },
  });
  return exhibitors.map((exhibitor) => ({
    id: exhibitor.id,
    name: exhibitor.name,
    eventName: exhibitor.event.name,
    leads: exhibitor.leads.map((lead) => ({
      leadId: lead.id,
      name: lead.sharedName ?? "",
      email: lead.sharedEmail ?? "",
      phone: lead.sharedPhone ?? "",
      church: lead.sharedChurch ?? "",
      sharedOn: formatInConferenceTime(lead.consentedAt, { dateStyle: "medium" }),
      status: lead.followUpStatus as FollowUpStatus,
      note: lead.followUpNote ?? "",
    })),
  }));
}

export async function updateFollowUp(account: { id: string; verifiedEmail: string }, raw: unknown) {
  const input = followUpInputSchema.parse(raw);
  // A lead on an archived event is view-only (#159); listing and exporting still work.
  const lead = await getPrisma().exhibitorLead.findFirst({
    where: { id: input.leadId, withdrawnAt: null, exhibitor: ownExhibitors(account.verifiedEmail) },
    select: { event: { select: { archivedAt: true, isBillingContainer: true } } },
  });
  if (isArchivedReadOnly(lead?.event)) throw new ExhibitorError("UNAVAILABLE", EVENT_ARCHIVED_SELF_SERVICE_MESSAGE);
  const changed = await getPrisma().exhibitorLead.updateMany({
    where: { id: input.leadId, withdrawnAt: null, exhibitor: ownExhibitors(account.verifiedEmail) },
    data: { followUpStatus: input.status, followUpNote: input.note || null },
  });
  if (changed.count === 0) throw new ExhibitorError("NOT_FOUND", "That lead was not found. It may have been withdrawn.");
}

/** The contact's own leads as a CSV, audited per exhibitor with a count only. */
export async function exportExhibitorLeads(account: { id: string; verifiedEmail: string }) {
  const exhibitors = await listExhibitorLeads(account);
  if (exhibitors.length === 0) throw new ExhibitorError("NOT_FOUND", "There are no booth leads for this account.");
  const rows: LeadExportRow[] = exhibitors.flatMap((exhibitor) => exhibitor.leads.map((lead) => ({
    exhibitor: exhibitor.name, event: exhibitor.eventName, name: lead.name, email: lead.email, phone: lead.phone,
    church: lead.church, sharedOn: lead.sharedOn, status: lead.status, note: lead.note,
  })));
  const owners = await getPrisma().exhibitor.findMany({ where: { id: { in: exhibitors.map((item) => item.id) } }, select: { id: true, eventId: true } });
  for (const owner of owners) {
    await writeAuditLog({
      eventId: owner.eventId,
      action: "EXHIBITOR_LEADS_EXPORTED",
      entityType: "Exhibitor",
      entityId: owner.id,
      summary: "An exhibitor contact downloaded their booth leads.",
      metadata: { attendeeAccountId: account.id, count: exhibitors.find((item) => item.id === owner.id)?.leads.length ?? 0 },
    });
  }
  return leadsCsv(rows);
}

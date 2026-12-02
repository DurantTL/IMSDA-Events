import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import type { EventAnnouncementOptOutRow } from "@/modules/communications/types";
import { announcementRecipientEmail } from "@/modules/communications/announcement-broadcast-preview";
import {
  announcementOptOutFor,
  deriveUnsubscribeToken,
  hashUnsubscribeToken,
  isWellFormedUnsubscribeToken,
  type UnsubscribeTokenSubject,
  normalizeEmailAddress,
  optOutScopeKey,
  type AnnouncementOptOutRow,
  type AnnouncementOptOutScope,
} from "@/modules/communications/email-preferences";
import { formatPersonName } from "@/lib/person-name";

type OptOutClient = Pick<PrismaClient, "emailAnnouncementOptOut"> | Prisma.TransactionClient;

/**
 * Every opt-out that could apply to these addresses for this event: the event's own and the global ones. One query
 * for a whole broadcast, so the review and the send count from the same rows. A club message (#2085) passes its club's
 * id instead, and also gets that club's opt-out; without it a club row is never loaded.
 */
export async function loadAnnouncementOptOuts(
  client: OptOutClient,
  emails: readonly string[],
  eventId: string,
  organizationId = "",
  calendar = false,
): Promise<AnnouncementOptOutRow[]> {
  const normalized = [...new Set(emails.map(normalizeEmailAddress).filter(Boolean))];
  if (normalized.length === 0) return [];
  const rows = await client.emailAnnouncementOptOut.findMany({
    where: {
      normalizedEmail: { in: normalized },
      OR: [{ scope: "ALL" }, { scope: "EVENT", eventId }, ...(organizationId ? [{ scope: calendar ? "CLUB_CALENDAR" as const : "CLUB" as const, organizationId }] : [])],
    },
    select: { normalizedEmail: true, scope: true, eventId: true, organizationId: true },
  });
  return rows;
}

/**
 * The opt-outs that could apply to club calendar reminders (#2088) for these addresses across several clubs: the global
 * ones and each club's own calendar opt-out. One query for a whole sweep. A club-message opt-out is never loaded.
 */
export async function loadClubCalendarOptOuts(
  client: OptOutClient,
  emails: readonly string[],
  organizationIds: readonly string[],
): Promise<AnnouncementOptOutRow[]> {
  const normalized = [...new Set(emails.map(normalizeEmailAddress).filter(Boolean))];
  if (normalized.length === 0) return [];
  return client.emailAnnouncementOptOut.findMany({
    where: {
      normalizedEmail: { in: normalized },
      OR: [{ scope: "ALL" }, ...(organizationIds.length > 0 ? [{ scope: "CLUB_CALENDAR" as const, organizationId: { in: [...organizationIds] } }] : [])],
    },
    select: { normalizedEmail: true, scope: true, eventId: true, organizationId: true },
  });
}

/** The opt-out that applies right now to one address for one event, for the delivery step's last check. */
export async function findAnnouncementOptOut(
  client: OptOutClient,
  email: string,
  eventId: string,
  organizationId = "",
  calendar = false,
): Promise<AnnouncementOptOutScope | null> {
  return announcementOptOutFor(await loadAnnouncementOptOuts(client, [email], eventId, organizationId, calendar), email, eventId, organizationId, calendar);
}

/**
 * The opaque link token for an address and an event, recorded so the link can be resolved. Idempotent: a retried or
 * repeated delivery gets the same token and writes nothing new.
 */
export async function issueUnsubscribeToken(
  client: Pick<PrismaClient, "emailUnsubscribeToken"> | Prisma.TransactionClient,
  subject: UnsubscribeTokenSubject,
): Promise<string> {
  const normalizedEmail = normalizeEmailAddress(subject.email);
  const organizationId = subject.organizationId || undefined;
  const calendar = Boolean(organizationId && subject.calendar);
  const token = deriveUnsubscribeToken({ email: normalizedEmail, eventId: subject.eventId, organizationId, calendar });
  const tokenHash = hashUnsubscribeToken(token);
  await client.emailUnsubscribeToken.upsert({
    where: { tokenHash },
    update: {},
    // An empty event id is a link not tied to an event (club messages): stored as no event.
    create: { tokenHash, normalizedEmail, eventId: subject.eventId || null, organizationId: organizationId ?? null, calendar },
  });
  return token;
}

/** The address, event and (for a club message) club a link was issued for, or null for anything not issued by us. */
export async function resolveUnsubscribeToken(token: string): Promise<UnsubscribeTokenSubject | null> {
  if (!isWellFormedUnsubscribeToken(token)) return null;
  const row = await getPrisma().emailUnsubscribeToken.findUnique({
    where: { tokenHash: hashUnsubscribeToken(token) },
    select: { normalizedEmail: true, eventId: true, organizationId: true, calendar: true },
  });
  if (!row) return null;
  return {
    email: row.normalizedEmail,
    eventId: row.eventId ?? "",
    ...(row.organizationId ? { organizationId: row.organizationId } : {}),
    ...(row.organizationId && row.calendar ? { calendar: true } : {}),
  };
}

export type OptOutSource = "UNSUBSCRIBE_PAGE" | "ONE_CLICK";

/**
 * Records an opt-out for an address. Idempotent: choosing the same scope again changes nothing and writes no second
 * audit row. The audit entry carries the scope and how it was recorded, never the address.
 */
export async function recordAnnouncementOptOut(input: {
  email: string;
  eventId: string;
  /** Required for a CLUB or CLUB_CALENDAR opt-out: the club whose messages or calendar reminders stop. */
  organizationId?: string;
  scope: AnnouncementOptOutScope;
  source: OptOutSource;
}) {
  if ((input.scope === "CLUB" || input.scope === "CLUB_CALENDAR") && !input.organizationId) throw new Error("A club opt-out needs the club.");
  const normalizedEmail = normalizeEmailAddress(input.email);
  const scopeKey = optOutScopeKey(input.scope, input.eventId, input.organizationId);
  try {
    return await recordOptOutOnce(input, normalizedEmail, scopeKey);
  } catch (error) {
    // Two requests for the same address and scope at once (a double click, a client that retries a one-click POST):
    // the loser hits the unique index. It is already opted out, which is what was asked.
    if ((error as { code?: string } | null)?.code === "P2002") {
      const existing = await getPrisma().emailAnnouncementOptOut.findUnique({
        where: { normalizedEmail_scopeKey: { normalizedEmail, scopeKey } },
        select: { id: true },
      });
      if (existing) return { recorded: false as const, id: existing.id };
    }
    throw error;
  }
}

async function recordOptOutOnce(
  input: { email: string; eventId: string; organizationId?: string; scope: AnnouncementOptOutScope; source: OptOutSource },
  normalizedEmail: string,
  scopeKey: string,
) {
  return getPrisma().$transaction(async (tx) => {
    const existing = await tx.emailAnnouncementOptOut.findUnique({
      where: { normalizedEmail_scopeKey: { normalizedEmail, scopeKey } },
      select: { id: true },
    });
    if (existing) return { recorded: false as const, id: existing.id };
    const row = await tx.emailAnnouncementOptOut.create({
      data: {
        normalizedEmail,
        scope: input.scope,
        eventId: input.scope === "EVENT" ? input.eventId : null,
        organizationId: input.scope === "CLUB" || input.scope === "CLUB_CALENDAR" ? input.organizationId : null,
        scopeKey,
        source: input.source,
      },
      select: { id: true },
    });
    await tx.auditLog.create({
      data: {
        eventId: input.eventId || undefined,
        action: "EMAIL_ANNOUNCEMENT_OPT_OUT_RECORDED",
        entityType: "EmailAnnouncementOptOut",
        entityId: row.id,
        correlationId: randomUUID(),
        summary: input.scope === "ALL"
          ? "A recipient opted out of all IMAdventist announcements."
          : input.scope === "CLUB"
            ? "A recipient opted out of one club's messages."
            : input.scope === "CLUB_CALENDAR"
              ? "A recipient opted out of one club's calendar reminders."
              : "A recipient opted out of this event's announcements.",
        metadata: { scope: input.scope, source: input.source, ...(input.scope === "CLUB" || input.scope === "CLUB_CALENDAR" ? { organizationId: input.organizationId } : {}) },
      },
    });
    return { recorded: true as const, id: row.id };
  });
}

/**
 * Re-subscribes an address to what its link covers: clears its event opt-out (or, for a club link, that club's) and any
 * global one. Never touches another event's or another club's opt-out.
 */
export async function removeAnnouncementOptOuts(input: { email: string; eventId: string; organizationId?: string; calendar?: boolean }) {
  const normalizedEmail = normalizeEmailAddress(input.email);
  return getPrisma().$transaction(async (tx) => {
    const removed = await tx.emailAnnouncementOptOut.deleteMany({
      where: {
        normalizedEmail,
        OR: [
          { scope: "ALL" },
          { scope: "EVENT", eventId: input.eventId },
          ...(input.organizationId ? [{ scope: input.calendar ? "CLUB_CALENDAR" as const : "CLUB" as const, organizationId: input.organizationId }] : []),
        ],
      },
    });
    if (removed.count > 0) {
      await tx.auditLog.create({
        data: {
          eventId: input.eventId || undefined,
          action: "EMAIL_ANNOUNCEMENT_OPT_OUT_REMOVED",
          entityType: "EmailAnnouncementOptOut",
          correlationId: randomUUID(),
          summary: "A recipient re-subscribed to announcements.",
          metadata: { removedCount: removed.count },
        },
      });
    }
    return { removedCount: removed.count };
  });
}

export type AnnouncementOptOutState = { event: boolean; club: boolean; all: boolean };

/** `club` is the link's own one-club choice: the club's messages, or (for a calendar link, #2088) its calendar reminders. */
export async function getAnnouncementOptOutState(email: string, eventId: string, organizationId = "", calendar = false): Promise<AnnouncementOptOutState> {
  const rows = await loadAnnouncementOptOuts(getPrisma(), [email], eventId, organizationId, calendar);
  return {
    event: rows.some((row) => row.scope === "EVENT"),
    club: rows.some((row) => row.scope === (calendar ? "CLUB_CALENDAR" : "CLUB")),
    all: rows.some((row) => row.scope === "ALL"),
  };
}

/**
 * Who in this event opted out of announcements, for staff: the registrations whose contact address has an opt-out,
 * with which kind. It is derived from the registrations the event already holds, so it never lists an address the
 * event has no registration for.
 */
export async function listEventAnnouncementOptOuts(eventId: string): Promise<EventAnnouncementOptOutRow[]> {
  const prisma = getPrisma();
  const registrations = await prisma.registration.findMany({
    where: { eventId },
    orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      confirmationCode: true,
      status: true,
      contactSnapshot: true,
      accountHolderPerson: { select: { normalizedEmail: true, firstName: true, lastName: true } },
    },
  });
  const withEmail = registrations.map((registration) => {
    const contact = registration.contactSnapshot && typeof registration.contactSnapshot === "object" && !Array.isArray(registration.contactSnapshot)
      ? registration.contactSnapshot as Record<string, unknown>
      : {};
    const first = typeof contact.firstName === "string" && contact.firstName.trim() ? contact.firstName.trim() : registration.accountHolderPerson?.firstName ?? "";
    const last = typeof contact.lastName === "string" && contact.lastName.trim() ? contact.lastName.trim() : registration.accountHolderPerson?.lastName ?? "";
    return {
      registration,
      email: announcementRecipientEmail(registration.contactSnapshot, registration.accountHolderPerson?.normalizedEmail ?? null),
      name: formatPersonName({ firstName: first, lastName: last }),
    };
  }).filter((entry) => entry.email);
  const optOuts = await prisma.emailAnnouncementOptOut.findMany({
    where: {
      normalizedEmail: { in: [...new Set(withEmail.map((entry) => entry.email))] },
      OR: [{ scope: "ALL" }, { scope: "EVENT", eventId }],
    },
    select: { normalizedEmail: true, scope: true, eventId: true, createdAt: true },
  });
  const rows: EventAnnouncementOptOutRow[] = [];
  for (const entry of withEmail) {
    const scope = announcementOptOutFor(optOuts, entry.email, eventId);
    // An event never matches a club opt-out; the check narrows the type for the row.
    if (!scope || scope === "CLUB" || scope === "CLUB_CALENDAR") continue;
    const match = optOuts.find((row) => row.normalizedEmail === entry.email && row.scope === scope);
    rows.push({
      registrationId: entry.registration.id,
      confirmationCode: entry.registration.confirmationCode,
      registrationStatus: entry.registration.status,
      contactName: entry.name,
      email: entry.email,
      scope,
      optedOutAt: (match?.createdAt ?? new Date(0)).toISOString(),
    });
  }
  return rows;
}

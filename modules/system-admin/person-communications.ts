import "server-only";

import { getPrisma } from "@/lib/prisma";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { auditCrossEventIdentityRead, PERSON_CROSS_EVENT_READ_ACTION, CROSS_EVENT_READ_ID_CAP } from "@/modules/people/identity-read-audit";
import { listMergedRecordIds } from "@/modules/people/person-merge-repository";
import { eventPermissions } from "@/modules/access/permissions";
import { findTimelineLinks, timelineLinkSelect, type TimelineLink } from "@/modules/communications/timeline-links";
import { isDisclosureAllowed, staffIdentityAudience } from "@/modules/people/disclosure-matrix";
import {
  NO_TIMELINE_FILTERS,
  PERSON_COMMUNICATIONS_LIMIT,
  timelineFilterQuery,
  timelineFilterWhere,
  type TimelineFilters,
  WITHHELD_SUBJECT,
  contentVisibility,
  messageDeliverySummary,
  messageTypeLabel,
  recipientRoleLabel,
  type DeliveryTone,
  type TimelineRecipientRole,
} from "@/modules/communications/timeline-domain";

/**
 * One person's communication history across events (#179), for a system administrator who opened it on purpose. It is
 * metadata only: the message text is never read, and the subject of a health-related message is replaced. Each load is
 * audited with ids, counts and the filters chosen, never an address, subject or text.
 */
export type PersonCommunicationRow = {
  id: string;
  eventId: string | null;
  eventName: string;
  messageType: string;
  recipientRole: TimelineRecipientRole;
  recipientEmail: string;
  subject: string;
  deliveryLabel: string;
  deliveryTone: DeliveryTone;
  deliveryDate: string | null;
  createdAt: string;
  attemptCount: number;
  /** The announcement, scheduled email or invoice delivery behind this message. */
  links: TimelineLink[];
};

export type PersonCommunications = {
  rows: PersonCommunicationRow[];
  limit: number;
  hasMore: boolean;
  types: { key: string; label: string }[];
  /** How many merged-away person records this history also covers. */
  mergedRecordCount: number;
};

/** Reloading the same list within this time writes no second audit entry. Downloads are always recorded. */
export const PERSON_COMMUNICATIONS_AUDIT_WINDOW_MINUTES = 15;

export type PersonCommunicationsViewer = { userId: string; scope: "full" | "clubs" | null; globalRole?: "SYSTEM_ADMIN" | null };

export type PersonCommunicationsTarget = { kind: "staff" | "account"; id: string; staffId: string | null; accountId: string | null };

/**
 * Only a system administrator ("full" scope) may open this; every other viewer gets `null` and nothing is read or audited.
 * The read goes through the identity disclosure matrix (reading a person's email is global reach, #128) and is audited
 * as a cross-event identity read.
 */
export async function loadPersonCommunications(
  viewer: PersonCommunicationsViewer,
  target: PersonCommunicationsTarget,
  options: { filters?: TimelineFilters; limit?: number; surface?: "PERSON_COMMUNICATIONS" | "PERSON_COMMUNICATIONS_EXPORT" } = {},
): Promise<PersonCommunications | null> {
  if (viewer.scope !== "full") return null;
  if (!isDisclosureAllowed("EMAIL", staffIdentityAudience({ globalRole: viewer.globalRole }), "READ")) return null;
  const prisma = getPrisma();

  const identity = await resolveMergedIdentity(target);
  const ownerClauses = [
    ...(identity.staffIds.length > 0 ? [{ accountUserId: { in: identity.staffIds } }] : []),
    ...(identity.accountIds.length > 0 ? [{ accountAttendeeId: { in: identity.accountIds } }] : []),
  ];
  const personClauses = [
    ...(identity.accountIds.length > 0 ? [{ attendeeAccountLinks: { some: { accountId: { in: identity.accountIds } } } }] : []),
    ...(identity.staffIds.length > 0 ? [{ userLinks: { some: { userId: { in: identity.staffIds } } } }] : []),
    ...(identity.personIds.length > 0 ? [{ id: { in: identity.personIds } }] : []),
  ];
  const limit = options.limit ?? PERSON_COMMUNICATIONS_LIMIT;
  const scope = {
    recipientKind: { not: "TEST" as const },
    OR: [
      ...ownerClauses,
      ...(personClauses.length > 0 ? [{ registration: { accountHolderPerson: { OR: personClauses } } }] : []),
    ],
  };
  if (scope.OR.length === 0) return { rows: [], limit, hasMore: false, types: [], mergedRecordCount: 0 };
  // Across events, dates are read as conference days.
  const conditions = timelineFilterWhere(options.filters ?? NO_TIMELINE_FILTERS, CONFERENCE_TIME_ZONE);
  const where = conditions.length > 0 ? { ...scope, AND: conditions } : scope;

  const found = await prisma.messageOutbox.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    // No body column is selected: this page never shows message text.
    select: {
      id: true,
      eventId: true,
      ...timelineLinkSelect,
      event: { select: { name: true } },
      templateKey: true,
      recipientKind: true,
      recipientEmail: true,
      subjectSnapshot: true,
      status: true,
      providerDeliveryStatus: true,
      attemptCount: true,
      capturedAt: true,
      sentAt: true,
      deliveredAt: true,
      failedAt: true,
      createdAt: true,
    },
  });
  const shown = found.slice(0, limit);
  const types = await prisma.messageOutbox.findMany({ where: scope, distinct: ["templateKey"], select: { templateKey: true } });

  // A system administrator may open every event's pages, so every permission applies to the links.
  const links = await findTimelineLinks(shown, eventPermissions);
  const rows = shown.map((row): PersonCommunicationRow => {
    // No event permissions are passed: across events, a health-related subject is always withheld.
    const visibility = contentVisibility(row.templateKey, []);
    const delivery = messageDeliverySummary({
      status: row.status,
      providerDeliveryStatus: row.providerDeliveryStatus,
      createdAt: row.createdAt.toISOString(),
      capturedAt: row.capturedAt?.toISOString() ?? null,
      sentAt: row.sentAt?.toISOString() ?? null,
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
      failedAt: row.failedAt?.toISOString() ?? null,
    });
    return {
      id: row.id,
      eventId: row.eventId,
      eventName: row.event?.name ?? "No event",
      messageType: messageTypeLabel(row.templateKey),
      recipientRole: recipientRoleLabel(row.recipientKind),
      recipientEmail: row.recipientEmail,
      subject: visibility.showSubject ? row.subjectSnapshot : WITHHELD_SUBJECT,
      deliveryLabel: delivery.label,
      deliveryTone: delivery.tone,
      deliveryDate: delivery.date,
      createdAt: row.createdAt.toISOString(),
      attemptCount: row.attemptCount,
      links: links.get(row.id) ?? [],
    };
  });

  // Audit before anything is returned: if the entry cannot be written, nothing is shown. Ids, counts and filters only.
  const eventIds = [...new Set(shown.flatMap((row) => (row.eventId ? [row.eventId] : [])))].sort();
  const surface = options.surface ?? "PERSON_COMMUNICATIONS";
  const audit = {
    actorUserId: viewer.userId,
    surface,
    entityId: target.id,
    resultIds: shown.map((row) => row.id),
    extra: {
      kind: target.kind,
      ...(target.staffId ? { staffId: target.staffId } : {}),
      ...(target.accountId ? { accountId: target.accountId } : {}),
      eventIds,
      filters: timelineFilterQuery(options.filters ?? NO_TIMELINE_FILTERS),
      // At most the shown ids are passed, so the helper's `truncated` stays false; `moreExist` says whether older messages exist.
      moreExist: found.length > limit ? 1 : 0,
      ...(identity.mergedPersonIds.length > 0 ? { mergedPersonIds: identity.mergedPersonIds } : {}),
    },
  };
  if (surface !== "PERSON_COMMUNICATIONS" || !(await alreadyRecorded(audit))) await auditCrossEventIdentityRead(audit);

  return {
    rows,
    limit,
    hasMore: found.length > limit,
    mergedRecordCount: identity.mergedPersonIds.length,
    types: (types ?? []).map((type) => ({ key: type.templateKey, label: messageTypeLabel(type.templateKey) })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}

/**
 * The person ids and sign-ins this history covers. The page's own accounts lead to their person records; merged records
 * (#127) are followed both ways through the ACTIVE merges, and every sign-in linked to any of them is included. Nothing
 * is rewritten, so an unmerge takes them straight back out.
 */
async function resolveMergedIdentity(target: PersonCommunicationsTarget) {
  const prisma = getPrisma();
  const accountIds = new Set(target.accountId ? [target.accountId] : []);
  const staffIds = new Set(target.staffId ? [target.staffId] : []);
  const [accountLinks, staffLinks] = await Promise.all([
    target.accountId ? prisma.attendeeAccountPersonLink.findMany({ where: { accountId: target.accountId }, select: { personId: true } }) : [],
    target.staffId ? prisma.userPersonLink.findMany({ where: { userId: target.staffId }, select: { personId: true } }) : [],
  ]);
  const own = [...new Set([...accountLinks, ...staffLinks].map((link) => link.personId))];
  const group = new Set(own);
  for (const personId of own) for (const id of await listMergedRecordIds(personId)) group.add(id);
  const mergedPersonIds = [...group].filter((id) => !own.includes(id)).sort();
  if (mergedPersonIds.length > 0) {
    const [otherAccounts, otherStaff] = await Promise.all([
      prisma.attendeeAccountPersonLink.findMany({ where: { personId: { in: mergedPersonIds } }, select: { accountId: true } }),
      prisma.userPersonLink.findMany({ where: { personId: { in: mergedPersonIds } }, select: { userId: true } }),
    ]);
    for (const link of otherAccounts) accountIds.add(link.accountId);
    for (const link of otherStaff) staffIds.add(link.userId);
  }
  return { accountIds: [...accountIds], staffIds: [...staffIds], personIds: [...group], mergedPersonIds };
}

/** Whether this viewer's same list of this person, with the same filters, was audited in the last few minutes. */
async function alreadyRecorded(audit: {
  actorUserId: string;
  surface: string;
  entityId: string;
  resultIds: string[];
  extra: Record<string, string | number | string[]>;
}) {
  const recent = await getPrisma().auditLog.findMany({
    where: {
      actorUserId: audit.actorUserId,
      action: PERSON_CROSS_EVENT_READ_ACTION,
      entityId: audit.entityId,
      createdAt: { gte: new Date(Date.now() - PERSON_COMMUNICATIONS_AUDIT_WINDOW_MINUTES * 60_000) },
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { metadata: true },
  });
  // Everything the entry would say must match: a new message, account or merge is a different read.
  const expected = { ...audit.extra, surface: audit.surface, resultIds: audit.resultIds.slice(0, CROSS_EVENT_READ_ID_CAP) };
  return recent.some(({ metadata }) => {
    const stored = metadata as Record<string, unknown> | null;
    return stored !== null && Object.entries(expected).every(([key, value]) => JSON.stringify(stored[key]) === JSON.stringify(value));
  });
}

import "server-only";

import { isNotificationEnabled } from "@/modules/notifications/settings";
import { recordAlertFeedItem } from "@/modules/notifications/feed";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError, logInfo } from "@/lib/logger";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { loadBranding } from "@/modules/system-admin/branding";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { coordinatorGrantActive } from "@/modules/event-locations/domain";
import { grantMinistries, ministriesIncludeKind } from "@/modules/organizations/area-coordinator-ministries-domain";
import {
  buildLocationWaitlistDigest,
  digestIdempotencyKey,
  digestWindow,
  type DigestChange,
  type DigestEventSection,
} from "@/modules/event-locations/waitlist-digest-domain";

/**
 * Sends the daily location waitlist digest (#599) to Area Coordinators and
 * event staff. The scheduled outbox sweep calls this every few minutes; it does
 * nothing until the morning send time (Central), and then at most one email per
 * person per Central date goes out, covering everything that changed on the
 * waitlists they are responsible for since the last digest.
 *
 * - Who: a location's Area Coordinator, only while their grant is active and
 *   their account enabled (revoked or expired: no email), and only for the clubs of their ministries (#843), and the event
 *   administrators of the event (an active membership with the EVENT_ADMIN role
 *   on an active staff account). One person in both roles gets one email.
 * - Idempotent: each message has the key `location-waitlist-digest:<date>:<email>`,
 *   so a retry or a second run reuses the message. Changes are stamped
 *   `digestedAt` in the same transaction that queues the messages.
 * - Delivery: messages are queued in the outbox (with no event, like other
 *   account email) and delivered after the transaction. A delivery failure
 *   leaves the message queued with its status and backoff, and the sweep
 *   retries it; it never touches a registration.
 * - Nothing is queued while account email is not configured; the changes wait.
 */

export type LocationWaitlistDigestResult = {
  status: "NOT_DUE" | "NO_CHANGES" | "EMAIL_NOT_CONFIGURED" | "SWITCHED_OFF" | "QUEUED";
  dateKey: string;
  changesCovered: number;
  recipients: number;
  messageIds: string[];
  delivered: number;
};

type Db = Prisma.TransactionClient;

type Recipient = {
  email: string;
  name: string;
  accountUserId: string | null;
  accountAttendeeId: string | null;
  coordinator: boolean;
  staff: boolean;
  /** eventId -> locationId -> changes */
  changes: Map<string, Map<string, DigestChange[]>>;
};

function addChange(recipient: Recipient, eventId: string, locationId: string, change: DigestChange) {
  const perLocation = recipient.changes.get(eventId) ?? new Map<string, DigestChange[]>();
  const list = perLocation.get(locationId) ?? [];
  list.push(change);
  perLocation.set(locationId, list);
  recipient.changes.set(eventId, perLocation);
}

async function collectRecipients(
  tx: Db,
  changes: Array<{
    id: string;
    registrationId: string;
    eventId: string;
    locationId: string;
    kind: DigestChange["kind"];
    clubName: string;
    locationName: string;
    attendeeCount: number;
    place: number | null;
    occurredAt: Date;
  }>,
  now: Date,
) {
  const eventIds = [...new Set(changes.map((change) => change.eventId))];
  const locationIds = [...new Set(changes.map((change) => change.locationId))];
  const registrationIds = [...new Set(changes.map((change) => change.registrationId))];
  const [locations, memberships, registrationKinds] = await Promise.all([
    tx.eventLocation.findMany({
      where: { id: { in: locationIds } },
      select: {
        id: true,
        coordinator: {
          select: {
            id: true,
            email: true,
            displayName: true,
            disabledAt: true,
            areaCoordinatorGrant: { select: { revokedAt: true, expiresAt: true, ministries: true } },
          },
        },
      },
    }),
    tx.eventMembership.findMany({
      where: {
        eventId: { in: eventIds },
        role: "EVENT_ADMIN",
        status: "ACTIVE",
        // An activated staff account whose sign-in has not been disabled.
        user: { accountStatus: "ACTIVE", NOT: { credential: { is: { disabledAt: { not: null } } } } },
      },
      select: { eventId: true, user: { select: { id: true, email: true, displayName: true } } },
    }),
    // The club's ministry, so a coordinator only hears about their own ministry's clubs (#843).
    tx.registration.findMany({
      where: { id: { in: registrationIds } },
      select: { id: true, clubRegistration: { select: { organization: { select: { clubKind: true } } } } },
    }),
  ]);
  const clubKindByRegistration = new Map(registrationKinds.map((row) => [row.id, row.clubRegistration?.organization.clubKind ?? null]));
  const coordinatorByLocation = new Map(locations.map((location) => [location.id, location.coordinator]));
  const staffByEvent = new Map<string, Array<{ id: string; email: string; displayName: string }>>();
  for (const membership of memberships) {
    const list = staffByEvent.get(membership.eventId) ?? [];
    list.push(membership.user);
    staffByEvent.set(membership.eventId, list);
  }

  const recipients = new Map<string, Recipient>();
  const recipientFor = (email: string, name: string) => {
    const key = email.trim().toLowerCase();
    let recipient = recipients.get(key);
    if (!recipient) {
      recipient = { email: key, name, accountUserId: null, accountAttendeeId: null, coordinator: false, staff: false, changes: new Map() };
      recipients.set(key, recipient);
    }
    return recipient;
  };

  for (const change of changes) {
    const digestChange: DigestChange = {
      id: change.id,
      kind: change.kind,
      clubName: change.clubName,
      attendeeCount: change.attendeeCount,
      place: change.place,
      occurredAt: change.occurredAt,
    };
    const coordinator = coordinatorByLocation.get(change.locationId);
    // A club of another ministry is not this coordinator's to hear about (#843); a registration with no club has no ministry and is unchanged.
    const clubKind = clubKindByRegistration.get(change.registrationId) ?? null;
    const inMinistry = !coordinator || clubKind === null || ministriesIncludeKind(grantMinistries(coordinator.areaCoordinatorGrant?.ministries), clubKind);
    if (coordinator && inMinistry && !coordinator.disabledAt && coordinatorGrantActive(coordinator.areaCoordinatorGrant, now)) {
      const recipient = recipientFor(coordinator.email, coordinator.displayName);
      recipient.coordinator = true;
      recipient.accountAttendeeId = coordinator.id;
      addChange(recipient, change.eventId, change.locationId, digestChange);
    }
    for (const user of staffByEvent.get(change.eventId) ?? []) {
      const recipient = recipientFor(user.email, user.displayName);
      recipient.staff = true;
      recipient.accountUserId = user.id;
      // A person who is both coordinator and administrator sees a change once.
      const already = recipient.changes.get(change.eventId)?.get(change.locationId)?.includes(digestChange);
      if (!already) addChange(recipient, change.eventId, change.locationId, digestChange);
    }
  }
  return recipients;
}

export async function sendDueLocationWaitlistDigests(
  now = new Date(),
  options: { deliver?: (messageIds: string[]) => Promise<{ sentIds: string[] }> } = {},
): Promise<LocationWaitlistDigestResult> {
  const window = digestWindow(now);
  const result: LocationWaitlistDigestResult = {
    status: "NOT_DUE",
    dateKey: window.dateKey,
    changesCovered: 0,
    recipients: 0,
    messageIds: [],
    delivered: 0,
  };
  if (!window.due) return result;
  // A system administrator can turn this digest off (#1016). Nothing is queued or stamped, so the changes wait.
  if (!await isNotificationEnabled("LOCATION_WAITLIST_DIGEST")) return { ...result, status: "SWITCHED_OFF" };

  const prisma = getPrisma();
  // Cheap early exit on the common run: nothing changed since the last digest.
  const waiting = await prisma.locationWaitlistChange.count({ where: { digestedAt: null, occurredAt: { lt: window.sendAt } } });
  if (waiting === 0) return { ...result, status: "NO_CHANGES" };
  if (!isAccountEmailConfigured()) {
    logInfo("Location waitlist digest is waiting for account email to be configured.", { waiting });
    return { ...result, status: "EMAIL_NOT_CONFIGURED" };
  }
  const sender = getAccountEmailSender(await loadBranding());

  const queued = await prisma.$transaction(async (tx) => {
    const changes = await tx.locationWaitlistChange.findMany({
      where: { digestedAt: null, occurredAt: { lt: window.sendAt } },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    });
    if (changes.length === 0) return { changesCovered: 0, messageIds: [] as string[], recipients: 0 };

    const recipients = await collectRecipients(tx, changes, now);
    const events = await tx.event.findMany({
      where: { id: { in: [...new Set(changes.map((change) => change.eventId))] } },
      select: { id: true, name: true },
    });
    const eventNames = new Map(events.map((event) => [event.id, event.name]));
    const locationNames = new Map(changes.map((change) => [change.locationId, change.locationName]));

    const messageIds: string[] = [];
    // Changes a recipient did not get in this run, because they already had today's digest.
    const heldBack = new Set<string>();
    for (const recipient of recipients.values()) {
      const idempotencyKey = digestIdempotencyKey(window.dateKey, recipient.email);
      const existing = await tx.messageOutbox.findUnique({ where: { idempotencyKey }, select: { id: true } });
      // Today's digest already went to this person: their changes wait for tomorrow's.
      if (existing) {
        for (const perLocation of recipient.changes.values()) {
          for (const list of perLocation.values()) for (const held of list) if (held.id) heldBack.add(held.id);
        }
        continue;
      }
      const sections: DigestEventSection[] = [...recipient.changes.entries()].map(([eventId, perLocation]) => ({
        eventName: eventNames.get(eventId) ?? "Event",
        locations: [...perLocation.entries()].map(([locationId, list]) => ({
          locationName: locationNames.get(locationId) ?? "Location",
          changes: list,
        })),
      }));
      const content = buildLocationWaitlistDigest({
        recipientName: recipient.name,
        dateKey: window.dateKey,
        sections,
        reason: recipient.coordinator && recipient.staff ? "BOTH" : recipient.coordinator ? "COORDINATOR" : "STAFF",
      });
      const message = await tx.messageOutbox.create({
        data: {
          eventId: null,
          // Attached to the person's own account when they hold only one role;
          // a person in both has one email and no single account to attach it to.
          accountUserId: recipient.staff && !recipient.coordinator ? recipient.accountUserId : null,
          accountAttendeeId: recipient.coordinator && !recipient.staff ? recipient.accountAttendeeId : null,
          templateKey: "LOCATION_WAITLIST_DIGEST",
          recipientKind: "INTERNAL",
          recipientEmail: recipient.email,
          recipientName: recipient.name.trim() || null,
          senderNameSnapshot: sender.name,
          senderEmailSnapshot: sender.address,
          replyToEmailSnapshot: sender.replyTo,
          subjectSnapshot: content.subject,
          bodyTextSnapshot: content.bodyText,
          metadata: {
            trigger: "LOCATION_WAITLIST_DIGEST",
            digestDate: window.dateKey,
            eventIds: [...recipient.changes.keys()],
            accountEmail: true,
            realDelivery: true,
            changeCount: [...recipient.changes.values()].reduce((sum, perLocation) => sum + [...perLocation.values()].reduce((n, list) => n + list.length, 0), 0),
          },
          idempotencyKey,
          correlationId: randomUUID(),
          status: "PENDING",
        },
        select: { id: true },
      });
      messageIds.push(message.id);
    }

    // Stamped in the same transaction that queued the emails, and only the
    // changes every one of whose recipients got a message in this run. A change
    // with a recipient who already had today's digest stays for tomorrow's, so
    // nobody misses it. Changes nobody is responsible for are stamped too, so
    // they do not pile up.
    const stampable = changes.filter((change) => !heldBack.has(change.id)).map((change) => change.id);
    if (stampable.length > 0) {
      await tx.locationWaitlistChange.updateMany({
        where: { id: { in: stampable }, digestedAt: null },
        data: { digestedAt: now },
      });
    }
    // The feed item (#1033) beside the digest emails, in the same transaction: one per digest date. Counts only.
    if (messageIds.length > 0) {
      await recordAlertFeedItem(tx, {
        notificationKey: "LOCATION_WAITLIST_DIGEST",
        occurrenceKey: `location-waitlist-digest:${window.dateKey}`,
        summary: `The daily location waitlist digest went out, covering ${stampable.length} ${stampable.length === 1 ? "change" : "changes"}.`,
        href: "/overview",
      });
    }
    return { changesCovered: stampable.length, messageIds, recipients: recipients.size };
  });

  const outcome: LocationWaitlistDigestResult = {
    ...result,
    status: queued.changesCovered === 0 ? "NO_CHANGES" : "QUEUED",
    changesCovered: queued.changesCovered,
    recipients: queued.recipients,
    messageIds: queued.messageIds,
  };
  if (queued.messageIds.length === 0) return outcome;

  // After the commit. A failure leaves each message queued with its status and
  // backoff, and the sweep's next run delivers it.
  try {
    const delivery = await (options.deliver ?? ((messageIds) => processAccountEmailQueue({ messageIds })))(queued.messageIds);
    outcome.delivered = delivery.sentIds.length;
  } catch (error) {
    logError("Location waitlist digest emails were queued but not delivered on the first attempt.", error, { messages: queued.messageIds.length });
  }
  return outcome;
}

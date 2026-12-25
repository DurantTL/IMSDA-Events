import "server-only";

import { randomUUID } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { neutralizePlaceholders } from "@/modules/club-applications/email";
import { AccountEmailNotConfiguredError, getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { hasEventEnded } from "@/modules/events/lifecycle";
import { recordAlertFeedItem } from "@/modules/notifications/feed";
import { isNotificationEnabled } from "@/modules/notifications/settings";
import { signupStatusLabels } from "@/modules/parent-signups/domain";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * Sign-ups that are declined or still waiting for approval, including changes to approved sign-ups, are kept after the event (#485);
 * `retention.ts` deletes declined and conference-overridden ones 90 days after it ends. Once an event has ended, the active system
 * administrators are told once how many it holds. The outbox sweep calls this; the event's name, two counts and a link are
 * all the email says: nothing about a child, a parent or a club.
 *
 * Counted: sign-ups (not children) that are DECLINED, and sign-ups that are PENDING. A parent's change to an approved
 * sign-up that no director has approved is PENDING, so it counts; contact-only changes apply at once and don't.
 *
 * The counts carry the same status words the pages use (`signupStatusLabels`).
 *
 * Once per event: a notice already in the outbox for the event stops another, and each message's idempotency key stops two
 * sweeps at once. While account email is not configured or the switch is off, nothing is queued and it is tried later.
 */

const KEY_PREFIX = "parent-signup-held";

export function heldSignupsPath(eventId: string) {
  return `/more/club-assignments?event=${encodeURIComponent(eventId)}#parent-signups-heading`;
}

function link(path: string) {
  try {
    return new URL(path, getServerEnv().APP_BASE_URL).toString();
  } catch {
    return path;
  }
}

/** Ended events that hold sign-ups and have had no notice yet, with their counts. */
async function eventsOwedANotice(now: Date) {
  const prisma = getPrisma();
  const groups = await prisma.clubParentSubmission.groupBy({
    by: ["eventId", "status"],
    where: { status: { in: ["DECLINED", "PENDING"] } },
    _count: { _all: true },
  });
  if (groups.length === 0) return [];
  const events = await prisma.event.findMany({
    where: { id: { in: [...new Set(groups.map((group) => group.eventId))] } },
    select: { id: true, name: true, timezone: true, endsAt: true },
  });
  const ended = events.filter((candidate) => hasEventEnded(candidate, now));
  if (ended.length === 0) return [];
  // One read for every ended event's notices.
  const notices = await prisma.messageOutbox.findMany({
    where: { eventId: null, templateKey: "PARENT_SIGNUPS_HELD", OR: ended.map((event) => ({ idempotencyKey: { startsWith: `${KEY_PREFIX}:${event.id}:` } })) },
    select: { idempotencyKey: true },
  });
  const told = new Set(notices.map((notice) => notice.idempotencyKey?.split(":")[1]));
  return ended.filter((event) => !told.has(event.id)).map((event) => {
    const count = (status: "DECLINED" | "PENDING") => groups.find((group) => group.eventId === event.id && group.status === status)?._count._all ?? 0;
    return { id: event.id, name: event.name, declined: count("DECLINED"), pending: count("PENDING") };
  });
}

export type HeldSignupNoticeResult = { events: number; queued: number; failed: number };

export async function sendDueHeldSignupNotices(now = new Date()): Promise<HeldSignupNoticeResult> {
  const result: HeldSignupNoticeResult = { events: 0, queued: 0, failed: 0 };
  if (!(await isNotificationEnabled("PARENT_SIGNUPS_HELD"))) return result;
  const owed = await eventsOwedANotice(now);
  if (owed.length === 0) return result;

  const prisma = getPrisma();
  const admins = await prisma.user.findMany({
    where: { globalRole: "SYSTEM_ADMIN", accountStatus: "ACTIVE", NOT: { credential: { is: { disabledAt: { not: null } } } } },
    select: { id: true, email: true, displayName: true },
  });
  if (admins.length === 0) return result;
  const branding = await loadBranding(prisma);
  let from: ReturnType<typeof getAccountEmailSender>;
  try {
    from = getAccountEmailSender(branding);
  } catch (error) {
    if (error instanceof AccountEmailNotConfiguredError) return result;
    throw error;
  }

  const messageIds: string[] = [];
  for (const event of owed) {
    // One event that can't be queued is tried again next sweep and does not hold up the others.
    try {
      const eventName = neutralizePlaceholders(event.name);
      const bodyText = [
        "Hello,",
        "",
        `${eventName} has ended with parent sign-ups that are declined or still waiting for approval, including changes to approved sign-ups. Sign-ups that were declined and never approved, and approvals the conference overrode, are deleted 90 days after the event ends, unless a legal hold covers them. Sign-ups still waiting are kept until someone decides.`,
        "",
        `${signupStatusLabels.DECLINED} (declined by a director or the conference): ${event.declined}`,
        `${signupStatusLabels.PENDING}: ${event.pending}`,
        "",
        "See them (sign in as a system administrator):",
        link(heldSignupsPath(event.id)),
        "",
        branding.productName,
      ].join("\n");
      const created = await prisma.$transaction(async (tx) => {
        // One statement for every administrator, so a sweep running at the same time adds nothing.
        const rows = await tx.messageOutbox.createManyAndReturn({
          data: admins.map((admin) => ({
            eventId: null,
            accountUserId: admin.id,
            templateKey: "PARENT_SIGNUPS_HELD" as const,
            recipientKind: "INTERNAL" as const,
            recipientEmail: admin.email,
            recipientName: admin.displayName || null,
            senderNameSnapshot: from.name,
            senderEmailSnapshot: from.address,
            replyToEmailSnapshot: from.replyTo,
            subjectSnapshot: `Parent sign-ups held after ${eventName}`,
            bodyTextSnapshot: bodyText,
            metadata: { trigger: "PARENT_SIGNUPS_HELD", eventId: event.id, accountEmail: false, realDelivery: true },
            idempotencyKey: `${KEY_PREFIX}:${event.id}:${admin.id}`,
            correlationId: randomUUID(),
            status: "PENDING" as const,
          })),
          skipDuplicates: true,
          select: { id: true },
        });
        if (rows.length > 0) {
          await recordAlertFeedItem(tx, {
            notificationKey: "PARENT_SIGNUPS_HELD",
            occurrenceKey: `${KEY_PREFIX}:${event.id}`,
            summary: `An ended event has parent sign-ups: ${event.declined} ${signupStatusLabels.DECLINED}, ${event.pending} ${signupStatusLabels.PENDING}.`,
            href: heldSignupsPath(event.id),
          });
        }
        return rows;
      });
      if (created.length > 0) result.events += 1;
      result.queued += created.length;
      messageIds.push(...created.map((row) => row.id));
    } catch (error) {
      result.failed += 1;
      logError("A held parent sign-up notice could not be queued.", error, { eventId: event.id });
    }
  }

  if (messageIds.length > 0 && isAccountEmailConfigured()) {
    try {
      await processAccountEmailQueue({ messageIds });
    } catch (error) {
      logError("A held parent sign-up notice could not be delivered now.", error, { count: messageIds.length });
    }
  }
  return result;
}

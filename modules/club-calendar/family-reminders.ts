import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { resolveClubMessageAudience } from "@/modules/club-messages/audience";
import type { ClubMessageAudience } from "@/modules/club-messages/domain";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { loadBranding } from "@/modules/system-admin/branding";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { EMAIL_DELIVERY_BATCH_SIZE } from "@/modules/communications/delivery-timing";
import { CLUB_CALENDAR_REMINDER_TEMPLATE_KEY, normalizeEmailAddress } from "@/modules/communications/email-preferences";
import {
  CLUB_CALENDAR_FEATURE_KEY,
  REMINDER_RUN_CAP,
  REMINDER_START_HOUR,
  conferenceHour,
  conferenceToday,
  familyLeadDays,
  familyReminderEmail,
  familyReminderEligible,
  familyReminderIdempotencyKey,
  calendarReminderIdempotencyKey,
  reminderDateBounds,
  reminderIsDue,
  type ClubCalendarKind,
} from "@/modules/club-calendar/domain";

/**
 * Family reminders for the club calendar (#1999), run by the same scheduled sweep as the leaders' reminders.
 *
 * Optional and off by default: a club's director or deputy switches it on, and it works only while the calendar, reminders
 * and this switch are all on. It reaches the parents and guardians named on the active youth and under-age members of the
 * club's current roster (the same contacts the club's own message tool reaches with "parents"; roster adults are never
 * included) and nobody else. People who opted out of all announcements or of this club's calendar reminders, addresses
 * suppressed after a bounce, and members whose person record was anonymized are left out, here and again at delivery.
 *
 * Nothing goes out retroactively: a family is reminded only for an item whose reminder time (8 a.m. on the first day it is
 * due) came after the switch was turned on (`familiesActiveSince`).
 *
 * Why it cannot send twice: the claim is a row in `ClubCalendarFamilyReminderLog`, unique on (item, item date), written in
 * the same transaction that queues the emails, exactly as for the leaders' reminder. The email names the item, date, time
 * and place; it never includes the item's notes, a link, or anything about a child.
 */

export type ClubFamilyReminderResult = { clubs: number; reminded: number; noRecipient: number; failed: number; delivered: number };

const FAMILY_AUDIENCE: ClubMessageAudience = { parents: true, staff: false, classLevels: [], staffTypes: [], unitIds: [] };
const AUDIENCE_OPTIONS = { calendar: true, excludeAnonymized: true };

export const emptyFamilyResult = (): ClubFamilyReminderResult => ({ clubs: 0, reminded: 0, noRecipient: 0, failed: 0, delivered: 0 });

export async function sendDueClubFamilyReminders(options: { now?: Date } = {}): Promise<ClubFamilyReminderResult> {
  const now = options.now ?? new Date();
  const result = emptyFamilyResult();
  if (conferenceHour(now) < REMINDER_START_HOUR) return result;
  if (!isAccountEmailConfigured()) return result;
  const prisma = getPrisma();

  const rows = await prisma.clubCalendarReminderSetting.findMany({
    where: {
      enabled: true,
      includeFamilies: true,
      organization: { ...conferenceClubWhere(), clubOptionalFeatures: { some: { featureKey: CLUB_CALENDAR_FEATURE_KEY } } },
    },
    select: { organizationId: true, daysBefore: true, includeFamilies: true, familiesActiveSince: true, familiesPreviousDays: true, familiesDaysChangedAt: true, organization: { select: { name: true } } },
  });
  // A club with no recorded switch-on moment never sends: without it there is no way to tell what would be retroactive.
  const settings = rows.filter((row) => row.includeFamilies === true && row.familiesActiveSince instanceof Date);
  result.clubs = settings.length;
  if (settings.length === 0) return result;
  const settingByClub = new Map(settings.map((setting) => [setting.organizationId, setting]));

  const bounds = reminderDateBounds(now);
  const candidates = await prisma.clubCalendarItem.findMany({
    where: { organizationId: { in: [...settingByClub.keys()] }, date: { gte: bounds.from, lte: bounds.to } },
    select: { id: true, organizationId: true, kind: true, title: true, date: true, startTime: true, endTime: true, location: true },
    orderBy: [{ date: "asc" }, { id: "asc" }],
  });
  const due = candidates.filter((item) => {
    const setting = settingByClub.get(item.organizationId)!;
    const days = familyLeadDays(item.date, setting);
    return reminderIsDue(item.date, days, now) && familyReminderEligible(item.date, days, setting.familiesActiveSince);
  });
  if (due.length === 0) return result;
  const logged = await prisma.clubCalendarFamilyReminderLog.findMany({ where: { itemId: { in: due.map((item) => item.id) } }, select: { itemId: true, itemDate: true } });
  const already = new Set(logged.map((row) => `${row.itemId}|${row.itemDate}`));
  const unreminded = due.filter((item) => !already.has(`${item.id}|${item.date}`));
  if (unreminded.length === 0) return result;

  // The audience is read once per club (opt-outs, suppressions and anonymized people already applied).
  const clubIds = [...new Set(unreminded.map((item) => item.organizationId))];
  const audienceByClub = new Map<string, Array<{ email: string; name: string }>>();
  for (const clubId of clubIds) {
    try {
      audienceByClub.set(clubId, (await resolveClubMessageAudience(prisma, clubId, FAMILY_AUDIENCE, now, AUDIENCE_OPTIONS)).recipients);
    } catch (error) {
      result.failed += 1;
      logError("A club's family reminder audience could not be read", error, { organizationId: clubId });
    }
  }
  const claimable = unreminded.filter((item) => (audienceByClub.get(item.organizationId)?.length ?? 0) > 0);
  result.noRecipient = unreminded.filter((item) => audienceByClub.get(item.organizationId)?.length === 0).length;
  const wanted = claimable.slice(0, REMINDER_RUN_CAP);

  const sender = getAccountEmailSender(await loadBranding());
  const messageIds: string[] = [];
  for (const item of wanted) {
    const setting = settingByClub.get(item.organizationId)!;
    const recipients = audienceByClub.get(item.organizationId)!;
    try {
      const ids = await prisma.$transaction(async (tx) => {
        // Re-read inside the transaction: a switch may have been turned off, or the item changed or deleted, since the reads above.
        const [currentSetting, feature, current] = await Promise.all([
          tx.clubCalendarReminderSetting.findUnique({ where: { organizationId: item.organizationId }, select: { enabled: true, daysBefore: true, includeFamilies: true, familiesActiveSince: true, familiesPreviousDays: true, familiesDaysChangedAt: true } }),
          tx.clubOptionalFeature.findUnique({ where: { organizationId_featureKey: { organizationId: item.organizationId, featureKey: CLUB_CALENDAR_FEATURE_KEY } }, select: { id: true } }),
          tx.clubCalendarItem.findUnique({ where: { id: item.id }, select: { id: true, date: true, kind: true, title: true, startTime: true, endTime: true, location: true } }),
        ]);
        if (!currentSetting?.enabled || currentSetting.includeFamilies !== true || !feature || !current) return [];
        const days = familyLeadDays(current.date, currentSetting);
        if (current.date !== item.date || !reminderIsDue(current.date, days, now) || !familyReminderEligible(current.date, days, currentSetting.familiesActiveSince)) return [];
        // A leader who is also a parent already has this item's reminder from the leaders' run: leave them out here, so
        // nobody gets two. Only addresses actually queued for it count (an opted-out leader still gets the family one, and so does one whose leader email was cancelled unsent).
        const leaderKeys = recipients.map((person) => calendarReminderIdempotencyKey(item.id, item.date, person.email));
        const queued = await tx.messageOutbox.findMany({ where: { idempotencyKey: { in: leaderKeys }, status: { not: "CANCELLED" } }, select: { recipientEmail: true } });
        const alreadyReminded = new Set(queued.map((row) => normalizeEmailAddress(row.recipientEmail)));
        const sendTo = recipients.filter((person) => !alreadyReminded.has(normalizeEmailAddress(person.email)));
        if (sendTo.length === 0) return [];
        const claimed = await tx.clubCalendarFamilyReminderLog.createMany({
          data: [{ itemId: item.id, itemDate: item.date, organizationId: item.organizationId, recipients: sendTo.length, sentAt: now }],
          skipDuplicates: true,
        });
        if (claimed.count === 0) return [];
        const correlationId = randomUUID();
        const created: string[] = [];
        for (const recipient of sendTo) {
          const content = familyReminderEmail({
            recipientName: recipient.name,
            clubName: setting.organization.name,
            item: { id: current.id, kind: current.kind as ClubCalendarKind, title: current.title, date: current.date, startTime: current.startTime, endTime: current.endTime, location: current.location },
          });
          const message = await tx.messageOutbox.create({
            data: {
              eventId: null,
              templateKey: CLUB_CALENDAR_REMINDER_TEMPLATE_KEY,
              recipientKind: "ACCOUNT",
              recipientEmail: recipient.email,
              recipientName: recipient.name.trim() || null,
              senderNameSnapshot: sender.name,
              senderEmailSnapshot: sender.address,
              replyToEmailSnapshot: sender.replyTo,
              subjectSnapshot: content.subject,
              bodyTextSnapshot: content.bodyText,
              metadata: { trigger: CLUB_CALENDAR_REMINDER_TEMPLATE_KEY, accountEmail: true, realDelivery: true, organizationId: item.organizationId, itemId: item.id, itemDate: item.date, familyRecipient: true } satisfies Prisma.InputJsonObject,
              idempotencyKey: familyReminderIdempotencyKey(item.id, item.date, recipient.email),
              correlationId,
              status: "PENDING",
            },
            select: { id: true },
          });
          created.push(message.id);
        }
        await writeAuditLog({
          action: "CLUB_CALENDAR_FAMILY_REMINDER_SENT",
          entityType: "ClubCalendarItem",
          entityId: item.id,
          summary: `Queued the family reminder for a club calendar item to ${sendTo.length} ${sendTo.length === 1 ? "person" : "people"}.`,
          metadata: { organizationId: item.organizationId, itemId: item.id, kind: current.kind, recipients: sendTo.length },
        }, tx);
        return created;
      }, { timeout: 30_000, maxWait: 10_000 });
      if (ids.length > 0) {
        result.reminded += 1;
        messageIds.push(...ids);
      }
    } catch (error) {
      result.failed += 1;
      logError("A club calendar family reminder could not be queued", error, { organizationId: item.organizationId, itemId: item.id });
    }
  }

  if (messageIds.length > 0) {
    try {
      const delivery = await processAccountEmailQueue({ messageIds, limit: Math.min(messageIds.length, EMAIL_DELIVERY_BATCH_SIZE) });
      result.delivered = delivery.sentIds.length;
    } catch (error) {
      // What does not go now stays queued for the scheduled sweep.
      logError("Club calendar family reminders were queued but could not be delivered immediately", error);
    }
  }
  return result;
}

// --- The re-check at delivery -------------------------------------------------------------------------------------

export const CLUB_CALENDAR_FAMILY_OBSOLETE_NOTE = "The calendar item was deleted, moved or has passed, or family reminders were turned off, or the recipient is no longer a parent or guardian on the club's roster, so the reminder was not sent.";

export type FamilyReminderCheck = null | { kind: "OBSOLETE"; note: string };

type FamilyCheckClient = Pick<ReturnType<typeof getPrisma>, "organization" | "clubCalendarReminderSetting" | "clubOptionalFeature" | "clubCalendarItem" | "clubRosterMember" | "emailAnnouncementOptOut" | "emailAddressSuppression">;

/**
 * Whether a queued family reminder is still wanted, read as it is now: the club is an active conference club, the
 * calendar, reminders and the family switch are on, the item still exists on the same date and has not passed, and the
 * address is still a parent or guardian on the active roster who has not opted out and whose person was not anonymized.
 * A failed read throws; the delivery worker then retries instead of sending on a guess.
 */
export async function clubFamilyReminderCheck(
  message: { recipientEmail: string; metadata: unknown },
  now: Date,
  client: FamilyCheckClient = getPrisma(),
): Promise<FamilyReminderCheck> {
  const obsolete: FamilyReminderCheck = { kind: "OBSOLETE", note: CLUB_CALENDAR_FAMILY_OBSOLETE_NOTE };
  const record = message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata) ? message.metadata as Record<string, unknown> : {};
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  const organizationId = text(record.organizationId);
  const itemId = text(record.itemId);
  const itemDate = text(record.itemDate);
  if (!organizationId || !itemId || !itemDate) return obsolete;
  if (itemDate < conferenceToday(now)) return obsolete;
  const [club, setting, feature, item] = await Promise.all([
    client.organization.findFirst({ where: { id: organizationId, ...conferenceClubWhere() }, select: { id: true } }),
    client.clubCalendarReminderSetting.findUnique({ where: { organizationId }, select: { enabled: true, includeFamilies: true } }),
    client.clubOptionalFeature.findUnique({ where: { organizationId_featureKey: { organizationId, featureKey: CLUB_CALENDAR_FEATURE_KEY } }, select: { id: true } }),
    client.clubCalendarItem.findFirst({ where: { id: itemId, organizationId }, select: { date: true } }),
  ]);
  if (!club || !setting?.enabled || setting.includeFamilies !== true || !feature || !item || item.date !== itemDate) return obsolete;
  const audience = await resolveClubMessageAudience(client, organizationId, FAMILY_AUDIENCE, now, AUDIENCE_OPTIONS);
  const address = normalizeEmailAddress(message.recipientEmail);
  return audience.recipients.some((person) => person.email === address) ? null : obsolete;
}

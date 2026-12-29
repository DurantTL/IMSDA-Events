import "server-only";

import { randomUUID } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isGoogleSignInConfigured } from "@/integrations/oauth/google";
import { accountIdsWithTwoStepOn } from "@/modules/attendee-accounts/two-step-status";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { loadInviteContacts } from "@/modules/communications/invite-contacts";
import { loadBranding } from "@/modules/system-admin/branding";
import { buildLeadersWhere, type ClubLeaderFilters } from "@/modules/system-admin/club-leaders-model";
import { twoStepReminderEmail } from "@/modules/system-admin/two-step-reminder-email";

/**
 * "Finish setting up two-step sign-in" emails to current club leaders who haven't (#1410). Sent only when a Clubs
 * Administrator presses the button on Club leaders; at most one per person per day.
 */

export class TwoStepReminderError extends Error {
  constructor(public readonly code: "EMAIL_NOT_CONFIGURED" | "NOBODY_TO_REMIND", message: string) {
    super(message);
    this.name = "TwoStepReminderError";
  }
}

export type TwoStepReminderSelection = Pick<ClubLeaderFilters, "clubId" | "role"> & { accountId?: string };

/** Current leaders in the selection with no two-step sign-in, one entry per person with the clubs they lead. */
export async function listTwoStepReminderRecipients(selection: TwoStepReminderSelection, now = new Date()) {
  const where = buildLeadersWhere(selection, now);
  const grants = await getPrisma().clubDirectorGrant.findMany({
    where: {
      ...where,
      attendeeAccount: { status: "ACTIVE", disabledAt: null },
      ...(selection.accountId ? { attendeeAccountId: selection.accountId } : {}),
    } as never,
    orderBy: [{ organization: { name: "asc" } }, { id: "asc" }],
    select: {
      attendeeAccount: { select: { id: true, displayName: true, email: true } },
      organization: { select: { name: true } },
    },
  });
  const twoStep = await accountIdsWithTwoStepOn(grants.map((grant) => grant.attendeeAccount.id));
  const people = new Map<string, { accountId: string; name: string; email: string; clubNames: string[] }>();
  for (const grant of grants) {
    const account = grant.attendeeAccount;
    if (twoStep.has(account.id)) continue;
    const person = people.get(account.id) ?? { accountId: account.id, name: account.displayName, email: account.email, clubNames: [] };
    if (!person.clubNames.includes(grant.organization.name)) person.clubNames.push(grant.organization.name);
    people.set(account.id, person);
  }
  return [...people.values()];
}

/** Queues the reminders. Returns the new message ids for delivery, and how many were already reminded today. */
export async function sendTwoStepReminders(selection: TwoStepReminderSelection, actorUserId: string, now = new Date()) {
  if (!isAccountEmailConfigured()) {
    throw new TwoStepReminderError("EMAIL_NOT_CONFIGURED", "Account email isn't set up on this server, so reminders can't be sent yet.");
  }
  const recipients = await listTwoStepReminderRecipients(selection, now);
  if (recipients.length === 0) {
    throw new TwoStepReminderError("NOBODY_TO_REMIND", "Nobody here still needs to set up two-step sign-in.");
  }
  const prisma = getPrisma();
  const branding = await loadBranding(prisma);
  const sender = getAccountEmailSender(branding);
  const contacts = await loadInviteContacts(prisma);
  const portalUrl = new URL("/account/clubs", getServerEnv().APP_BASE_URL).toString();
  const day = formatInConferenceTime(now, { year: "numeric", month: "2-digit", day: "2-digit" });
  const correlationId = randomUUID();
  // The key holds the day, so a second press (or two people pressing at once) adds nothing for the same person. A reminder
  // that failed or was cancelled doesn't count: the next press gets a numbered key of its own.
  const baseKey = (accountId: string) => `club-two-step-reminder:${accountId}:${day}`;
  const earlier = await prisma.messageOutbox.findMany({
    where: { OR: recipients.map((recipient) => ({ idempotencyKey: { startsWith: baseKey(recipient.accountId) } })) },
    select: { idempotencyKey: true, status: true },
  });
  const keyFor = (accountId: string) => {
    const mine = earlier.filter((message) => message.idempotencyKey.startsWith(baseKey(accountId)));
    const reached = mine.find((message) => message.status !== "FAILED" && message.status !== "CANCELLED");
    if (reached) return reached.idempotencyKey;
    return mine.length === 0 ? baseKey(accountId) : `${baseKey(accountId)}:${mine.length + 1}`;
  };
  const created = await prisma.messageOutbox.createManyAndReturn({
    data: recipients.map((recipient) => {
      const content = twoStepReminderEmail({
        name: recipient.name,
        email: recipient.email,
        clubNames: recipient.clubNames,
        portalUrl,
        helpEmail: contacts.helpEmail,
        productName: branding.productName,
        googleSignIn: isGoogleSignInConfigured(),
      });
      return {
        eventId: null,
        templateKey: "CLUB_TEAM_ROLE_NOTIFICATION",
        recipientKind: "ACCOUNT" as const,
        recipientEmail: recipient.email,
        recipientName: recipient.name.trim() || null,
        accountAttendeeId: recipient.accountId,
        senderNameSnapshot: sender.name,
        senderEmailSnapshot: sender.address,
        replyToEmailSnapshot: sender.replyTo,
        subjectSnapshot: content.subject,
        bodyTextSnapshot: content.bodyText,
        metadata: { trigger: "CLUB_TWO_STEP_REMINDER", accountEmail: true, realDelivery: true },
        idempotencyKey: keyFor(recipient.accountId),
        correlationId,
        status: "PENDING" as const,
      };
    }),
    skipDuplicates: true,
    select: { id: true },
  });
  if (created.length > 0) {
    await writeAuditLog({
      actorUserId,
      action: "CLUB_TWO_STEP_REMINDERS_SENT",
      entityType: "AttendeeAccount",
      ...(selection.accountId ? { entityId: selection.accountId } : {}),
      summary: `Sent ${created.length} two-step sign-in reminder${created.length === 1 ? "" : "s"} to club leaders.`,
      metadata: { count: created.length, organizationId: selection.clubId, role: selection.role },
      correlationId,
    });
  }
  return { sent: created.length, alreadyReminded: recipients.length - created.length, messageIds: created.map((message) => message.id) };
}

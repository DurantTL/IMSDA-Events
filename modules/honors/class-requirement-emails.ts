import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { logError } from "@/lib/logger";
import { suppressionNote } from "@/modules/communications/delivery-hold";
import { loadEventEmailSettings } from "@/modules/communications/effective-delivery";
import { processQueuedMessageIdsAfterCommit } from "@/modules/communications/messaging-repository";
import { offeringHonorsSelect, summarizeOfferingHonors } from "@/modules/honors/offering-honors";
import { contactOf } from "@/modules/honors/waitlist-repository";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * "What to bring" emails: when someone is signed up for a class that has a special requirement, whoever registered them
 * (a club's director, or a group registration's contact) is sent the class's requirement text. One email per
 * registration, class and wording: a second youth or a later save sends nothing more, and changed wording is sent with the
 * next sign-up. No youth is named. Runs after the pick transaction has committed, from the change rows it wrote. Like the
 * waitlist offer, it is about the recipient's own registration, so it has no staff switch. While an event's email is
 * paused nothing is written, so the next sign-up after it resumes sends it. Ended and archived events send nothing.
 */
export async function sendClassRequirementEmails(changeIds: readonly string[], now = new Date()) {
  if (changeIds.length === 0) return;
  const prisma = getPrisma();
  const joined = await prisma.honorClassChange.findMany({
    where: { id: { in: [...changeIds] }, kind: "JOINED" },
    select: { offeringId: true, enrollmentId: true },
  });
  if (joined.length === 0) return;
  const enrollments = await prisma.honorEnrollment.findMany({
    where: {
      id: { in: joined.map((row) => row.enrollmentId) },
      offering: { requirementNote: { not: "" } },
      registration: { status: { in: ["SUBMITTED", "CONFIRMED"] }, event: { endsAt: { gte: now }, archivedAt: null } },
    },
    select: {
      offeringId: true,
      registrationId: true,
      organizationId: true,
      offering: { select: { requirementNote: true, honors: offeringHonorsSelect, session: { select: { name: true } } } },
      registration: {
        select: {
          eventId: true,
          contactSnapshot: true,
          accountHolderPerson: { select: { firstName: true, lastName: true, normalizedEmail: true } },
          event: { select: { name: true } },
        },
      },
    },
  });
  const messageIds: string[] = [];
  const done = new Set<string>();
  for (const enrollment of enrollments) {
    const note = enrollment.offering.requirementNote.trim();
    const wording = createHash("sha256").update(note).digest("hex").slice(0, 16);
    const idempotencyKey = `honor-class-requirements:${enrollment.registrationId}:${enrollment.offeringId}:${wording}`;
    if (!note || done.has(idempotencyKey)) continue;
    done.add(idempotencyKey);
    // One class that can't be queued must not lose the others.
    try {
      const { email, name } = contactOf(enrollment.registration);
      if (!email) continue;
      const { eventId, event } = enrollment.registration;
      const settings = await loadEventEmailSettings(prisma, eventId);
      // No row while paused: the key is permanent, so a held row would never be sent.
      if (!settings || suppressionNote(settings)) continue;
      const { productName } = await loadBranding(prisma);
      const className = summarizeOfferingHonors(enrollment.offering.honors).honorName;
      const session = enrollment.offering.session?.name;
      const link = enrollment.organizationId
        ? ["Your club's classes:", `${getServerEnv().APP_BASE_URL}/account/clubs/${enrollment.organizationId}/events/${eventId}`, ""]
        : [];
      const message = await prisma.messageOutbox.upsert({
        where: { idempotencyKey },
        update: {},
        create: {
          eventId,
          registrationId: enrollment.registrationId,
          templateKey: "HONOR_CLASS_REQUIREMENTS",
          recipientKind: "INTERNAL",
          recipientEmail: email,
          recipientName: name || null,
          senderNameSnapshot: settings.senderName,
          senderEmailSnapshot: settings.senderEmail,
          replyToEmailSnapshot: settings.replyToEmail,
          subjectSnapshot: `What to bring for ${className}: ${event.name}`,
          bodyTextSnapshot: [
            `Hello ${name || "there"},`,
            "",
            `You signed up for ${session ? `${className} (${session})` : className} at ${event.name}. Here is what the class asks for:`,
            "",
            note,
            "",
            ...link,
            productName,
          ].join("\n"),
          metadata: {
            trigger: "HONOR_CLASS_REQUIREMENTS",
            deliveryMode: settings.deliveryMode,
            realDelivery: settings.deliveryMode === "EXTERNAL_EMAIL",
            honorOfferingId: enrollment.offeringId,
          },
          idempotencyKey,
          correlationId: randomUUID(),
          status: "PENDING",
        },
        select: { id: true, status: true },
      });
      if (message.status === "PENDING") messageIds.push(message.id);
    } catch (error) {
      logError("A class requirement email could not be queued.", error, { honorOfferingId: enrollment.offeringId });
    }
  }
  if (messageIds.length === 0) return;
  try {
    await processQueuedMessageIdsAfterCommit(messageIds);
  } catch (error) {
    logError("Class requirement emails were queued but not delivered on the first attempt.", error, { messages: messageIds.length });
  }
}

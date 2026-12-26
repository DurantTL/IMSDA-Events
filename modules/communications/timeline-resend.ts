import "server-only";

import { getPrisma } from "@/lib/prisma";
import { checkRecipientDeliverable, loadEventEmailSettings } from "@/modules/communications/effective-delivery";
import { messageRetryRequestFingerprint } from "@/modules/communications/message-retry-domain";
import { MessagingError } from "@/modules/communications/messaging-error";
import { retryMessage } from "@/modules/communications/messaging-repository";
import { sendAgainRefusal, SUPERSEDING_STATUSES } from "@/modules/communications/timeline-domain";
import { registrationContactEmail } from "@/modules/communications/timeline-repository";

/**
 * "Send again" on a registration's communication timeline (#179). It goes through the ordinary message retry, so the
 * copy is a new row linked to the old one, the old one is not touched, delivery checks opt-outs and suppressed
 * addresses again, and the retry is audited. The extra rules here (which types, only a failed one, only to the
 * registration's current contact) are checked in the same transaction that makes the copy.
 */
export async function resendTimelineMessage(input: {
  eventId: string;
  registrationId: string;
  messageId: string;
  clientRequestId: string;
  actorUserId: string;
}) {
  const prisma = getPrisma();
  const { eventId, registrationId, messageId } = input;
  const [source, settings] = await Promise.all([
    prisma.messageOutbox.findFirst({ where: { id: messageId, eventId, registrationId } }),
    loadEventEmailSettings(prisma, eventId),
  ]);
  if (!source) throw new MessagingError("MESSAGE_NOT_FOUND", "That message is no longer available.");
  const requestFingerprint = messageRetryRequestFingerprint({
    eventId,
    sourceMessageId: source.id,
    deliveryMode: settings?.deliveryMode ?? "LOCAL_CAPTURE",
    registrationId: source.registrationId,
    templateVersionId: source.templateVersionId,
    templateKey: source.templateKey,
    recipientKind: source.recipientKind,
    recipientEmail: source.recipientEmail,
    recipientName: source.recipientName,
    senderNameSnapshot: source.senderNameSnapshot,
    senderEmailSnapshot: source.senderEmailSnapshot,
    replyToEmailSnapshot: source.replyToEmailSnapshot,
    subjectSnapshot: source.subjectSnapshot,
    bodyTextSnapshot: source.bodyTextSnapshot,
  });

  return retryMessage(eventId, messageId, { clientRequestId: input.clientRequestId, requestFingerprint }, input.actorUserId, undefined, async (tx, current) => {
    const [registration, resend, later] = await Promise.all([
      tx.registration.findFirst({
        where: { id: registrationId, eventId },
        select: { status: true, contactSnapshot: true, accountHolderPerson: { select: { normalizedEmail: true } } },
      }),
      tx.messageOutbox.findFirst({ where: { retryOfMessageId: current.id }, select: { id: true } }),
      tx.messageOutbox.findFirst({
        where: {
          eventId,
          registrationId,
          templateKey: current.templateKey,
          recipientEmail: { equals: current.recipientEmail, mode: "insensitive" },
          status: { in: [...SUPERSEDING_STATUSES] },
          createdAt: { gt: current.createdAt },
        },
        select: { id: true },
      }),
    ]);
    const refusal = current.registrationId !== registrationId || !registration
      ? "That message is no longer available."
      : sendAgainRefusal({ ...current, currentContactEmail: registrationContactEmail(registration), hasResend: resend !== null,
        registrationStatus: registration.status,
        hasLaterSameType: later !== null,
      });
    if (refusal) throw new MessagingError("MESSAGE_NOT_RETRYABLE", refusal);
    if (!(await checkRecipientDeliverable(tx, current.recipientEmail)).deliverable) {
      throw new MessagingError("MESSAGE_NOT_RETRYABLE", "Email to this address is blocked because of a bounce or a spam complaint.");
    }
  });
}

import type { ClubPaymentActor } from "@/modules/club-payments/repository";

/**
 * The error a club charge operation raises, and who did it, kept apart so the automatic charging code (#2366) can use them
 * without loading the whole charges repository.
 */

export type ClubChargeErrorCode =
  | "NOT_FOUND"
  | "WRONG_STATE"
  | "CARD_NOT_AVAILABLE"
  | "MEMBER_NOT_FOUND"
  | "EMAIL_NOT_CONFIGURED"
  | "PAYMENT_UNAVAILABLE"
  | "PAYMENT_IN_PROGRESS"
  | "PAYMENT_FAILED"
  | "PAYMENT_UNCERTAIN"
  | "DATE_IN_PAST"
  | "DATE_TOO_FAR";

export class ClubChargeError extends Error {
  constructor(public readonly code: ClubChargeErrorCode, message: string) {
    super(message);
    this.name = "ClubChargeError";
  }
}

export function whoColumns(actor: ClubPaymentActor) {
  return "accountId" in actor ? { accountId: actor.accountId, userId: null } : { accountId: null, userId: actor.userId };
}

export function auditFields(actor: ClubPaymentActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } as Record<string, string> }
    : {
      actorUserId: actor.userId,
      metadata: { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) } as Record<string, string>,
    };
}

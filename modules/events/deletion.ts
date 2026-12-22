/**
 * Deleting an event at any stage (#620): the pure rules, kept free of the
 * database so they are unit-tested on their own. `deletion-repository.ts`
 * gathers the facts and performs the removal.
 */

export type EventDeletionCounts = {
  registrations: number;
  attendees: number;
  payments: number;
  invoices: number;
  honorEnrollments: number;
  locations: number;
  forms: number;
  messages: number;
  /** Outbound emails that had not gone out yet; cancelled by the deletion. */
  queuedMessages: number;
  /** Registration form submissions (public and club) that came through the forms. */
  formSubmissions: number;
  informationFormResponses: number;
  /** Data import runs recorded against the event. */
  imports: number;
  merchandiseOrders: number;
  /** Day pass orders (#1706), paid or not. They hold a buyer's name and email and may record money taken, so any one blocks. */
  dayPassOrders: number;
  /** Club-entered registration drafts (guests, responses, honor selections, roster ages). */
  clubRegistrationDrafts: number;
  /**
   * Registrations staff started by phone, on paper or at the door that are still open or sent to the registrant (#1510).
   * They hold typed-in answers and may have a live private link, so any one blocks the deletion. Discarded and sent ones
   * hold no answers and go with the event.
   */
  staffRegistrationDrafts: number;
  communityPosts: number;
  announcements: number;
  /** Succeeded payments that are not sandbox (test-mode) card payments. */
  realPayments: number;
  /** Money recorded into the event's scholarship fund (#398), reversal lines included. Real finance records, so it blocks. */
  scholarshipContributions: number;
  /** Sealed health copies of this event (#924). Deleted with the event (counts only; never what they hold). */
  healthSnapshots: number;
  /** Of those, copies a legal hold covers (an event hold, or a hold on the person). Any one blocks the deletion. */
  heldHealthSnapshots: number;
  /** Uploaded form files (#151) on a retention hold. Counts only; any one blocks the deletion. Files not on hold go with the event. */
  heldFormUploads: number;
  /** Append-only acknowledgment evidence rows (#150). Counts only; any one blocks the deletion. */
  acknowledgmentEvidence: number;
  /** Append-only withdrawals of acknowledgments (#130). Counts only; any one blocks the deletion. */
  acknowledgmentWithdrawals: number;
  /** Append-only typed-name signature rows (#1265). Counts only; any one blocks the deletion. */
  signatureEvidence: number;
  /** Visiting club requests sent for this event (#835, #2292). Counts only; any one blocks the deletion. */
  visitingClubRequests: number;
  /** Private links sent to visiting directors for this event (#835), used or not. Any one blocks the deletion. */
  visitingClubInvites: number;
};

export type EventDeletionFacts = {
  isPublished: boolean;
  counts: EventDeletionCounts;
};

export type EventDeletionActor = {
  globalRole?: "SYSTEM_ADMIN" | null;
  /** The actor's active role on this event, or null when they have none. */
  eventRole: string | null;
};

function plural(count: number, one: string, many = `${one}s`) {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

/**
 * Everything that makes an event history rather than a mistake (#704). Any one
 * of these blocks deletion for everybody: the schema would cascade through
 * them, but a deletion that silently erases registrations, money or imports
 * is refused instead.
 */
export function eventDeletionBlockers(counts: EventDeletionCounts) {
  const blockers: string[] = [];
  if (counts.registrations > 0) blockers.push(plural(counts.registrations, "registration"));
  if (counts.attendees > 0) blockers.push(plural(counts.attendees, "attendee"));
  if (counts.payments > 0) blockers.push(plural(counts.payments, "payment"));
  if (counts.invoices > 0) blockers.push(plural(counts.invoices, "invoice"));
  if (counts.scholarshipContributions > 0) blockers.push(plural(counts.scholarshipContributions, "scholarship fund contribution"));
  if (counts.honorEnrollments > 0) blockers.push(plural(counts.honorEnrollments, "honors enrollment"));
  if (counts.formSubmissions > 0) blockers.push(plural(counts.formSubmissions, "form submission"));
  if (counts.informationFormResponses > 0) blockers.push(plural(counts.informationFormResponses, "information form response"));
  if (counts.imports > 0) blockers.push(plural(counts.imports, "import run"));
  if (counts.merchandiseOrders > 0) blockers.push(plural(counts.merchandiseOrders, "merchandise order"));
  if (counts.dayPassOrders > 0) blockers.push(plural(counts.dayPassOrders, "day pass order"));
  if (counts.clubRegistrationDrafts > 0) blockers.push(plural(counts.clubRegistrationDrafts, "club registration draft"));
  if (counts.staffRegistrationDrafts > 0) blockers.push(plural(counts.staffRegistrationDrafts, "unfinished phone or paper registration"));
  if (counts.visitingClubRequests > 0) blockers.push(plural(counts.visitingClubRequests, "visiting club request"));
  if (counts.visitingClubInvites > 0) blockers.push(plural(counts.visitingClubInvites, "visiting club private link"));
  if (counts.communityPosts > 0) blockers.push(plural(counts.communityPosts, "community post"));
  if (counts.announcements > 0) blockers.push(plural(counts.announcements, "announcement"));
  if (counts.messages > 0) blockers.push(plural(counts.messages, "message"));
  // Acknowledgment evidence (#150) is append-only and its retention is a human decision, so an event that holds any is
  // never deleted: the safe default until someone decides how long it must be kept.
  if (counts.acknowledgmentEvidence > 0) blockers.push(plural(counts.acknowledgmentEvidence, "acknowledgment record"));
  // So are withdrawals of those acknowledgments (#130): a withdrawal always sits beside its acceptance, and is held to the same rule.
  if (counts.acknowledgmentWithdrawals > 0) blockers.push(plural(counts.acknowledgmentWithdrawals, "acknowledgment withdrawal record"));
  // Signature evidence (#1265) is append-only too, and held to the same rule.
  if (counts.signatureEvidence > 0) blockers.push(plural(counts.signatureEvidence, "signature record"));
  // A legal hold is never bypassed by deleting the event (#924): lift the hold first.
  if (counts.heldHealthSnapshots > 0) blockers.push(`${plural(counts.heldHealthSnapshots, "sealed health copy", "sealed health copies")} under a legal hold`);
  // A retention hold on an uploaded form file (#151) is never bypassed by deleting the event: release the hold first.
  if (counts.heldFormUploads > 0) blockers.push(`${plural(counts.heldFormUploads, "uploaded form file")} under a retention hold`);
  return blockers;
}

export type EventDeletionDecision = { allowed: true } | { allowed: false; reason: string };

/**
 * Only a system administrator may delete an event, and only one with nothing
 * attached: no registrations, payments, invoices, imports, form submissions or
 * other dependent records. Anything else is refused with the reason, and the
 * event is unpublished instead.
 */
export function decideEventDeletion(actor: EventDeletionActor, facts: EventDeletionFacts): EventDeletionDecision {
  if (actor.globalRole !== "SYSTEM_ADMIN") {
    return { allowed: false, reason: "Only a system administrator can delete an event." };
  }
  const blockers = eventDeletionBlockers(facts.counts);
  if (blockers.length > 0) {
    return {
      allowed: false,
      reason: `This event cannot be deleted because it has ${blockers.join(", ")}. Only an event with nothing attached (a test or duplicate event) can be deleted. Unpublish it instead to take it off the public site and keep its records.`,
    };
  }
  return { allowed: true };
}

/** The confirmation is the event's exact name; only surrounding whitespace is forgiven. */
export function eventNameConfirmed(eventName: string, typed: string) {
  return typed.trim() === eventName.trim() && eventName.trim().length > 0;
}

/** What the audit row keeps: identifiers, dates and counts, never attendee data. */
export type EventDeletionAuditMetadata = {
  eventId: string;
  name: string;
  startsAt: string;
  endsAt: string;
  wasPublished: boolean;
  counts: EventDeletionCounts;
};

/** Every deletion runs in one interactive transaction; this outlasts the 5 s default. */
export const EVENT_DELETION_TRANSACTION_TIMEOUT_MS = 120_000;
export const EVENT_DELETION_TRANSACTION_MAX_WAIT_MS = 10_000;

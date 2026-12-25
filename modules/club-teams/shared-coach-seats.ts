import "server-only";

import type { Prisma } from "@prisma/client";
import { ClubTeamError } from "@/modules/club-teams/errors";
import { getTeamSettings } from "@/modules/club-teams/settings-repository";
import { sharedCoachSeatChanges, type SharedCoachRow } from "@/modules/club-teams/shared-coach-seats-domain";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { calculateRosterTotal, registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { appendLedgerEntry, staffLedgerActor } from "@/modules/ledger/entries";
import { amendmentDeltaEntry, ledgerActor, systemActor, type LedgerActor } from "@/modules/ledger/domain";

type Tx = Prisma.TransactionClient;

/** Registrations whose attendees hold seats and charges. A waitlisted team's coach is settled when it is promoted. */
const SEATED_STATUSES = ["SUBMITTED", "CONFIRMED"] as const;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const isCoachSnapshot = (snapshot: unknown) => record(snapshot).teamRole === "COACH";

function cents(value: { toString(): string } | number) {
  return Math.round(Number(value.toString()) * 100);
}

/**
 * The attendee rows whose latest shared-coach seat change carries no charge: the seat is held there while the charge stays
 * on another registration (a member transfer). Attendance reconciliation does not price these rows.
 */
export async function seatsWithoutCharge(client: Pick<Tx, "auditLog">, eventId: string, registrationIds: string[]) {
  const changes = await client.auditLog.findMany({
    where: { eventId, action: "CLUB_TEAM_SHARED_COACH_SEAT", entityType: "Registration", entityId: { in: registrationIds } },
    orderBy: { createdAt: "asc" },
    select: { metadata: true },
  });
  const latest = new Map<string, boolean>();
  for (const change of changes) {
    const metadata = record(change.metadata);
    for (const raw of Array.isArray(metadata.attendees) ? metadata.attendees : []) {
      const entry = record(raw);
      if (typeof entry.attendeeId !== "string") continue;
      // Older entries carry the mark for the whole change only.
      latest.set(entry.attendeeId, typeof entry.chargeLeftInPlace === "boolean" ? entry.chargeLeftInPlace : metadata.chargeLeftInPlace === true);
    }
  }
  return new Set([...latest].flatMap(([attendeeId, left]) => (left ? [attendeeId] : [])));
}

/**
 * The people whose seat on one of this club's teams is already held without its charge (cancelled teams included), while
 * the registration that keeps the charge, the one they first moved from, is still submitted or confirmed.
 */
async function peopleChargedElsewhere(tx: Tx, eventId: string, organizationId: string, personIds: string[]) {
  const rows = await tx.registrationAttendee.findMany({
    where: { eventId, personId: { in: personIds }, registration: { clubRegistration: { is: { organizationId } } } },
    select: { id: true, personId: true, registrationId: true },
  });
  if (rows.length === 0) return [];
  const uncharged = await seatsWithoutCharge(tx, eventId, [...new Set(rows.map((row) => row.registrationId))]);
  const marked = [...new Set(rows.flatMap((row) => (uncharged.has(row.id) ? [row.personId] : [])))];
  if (marked.length === 0) return [];
  const moves = await tx.memberTransferRegistrationMove.findMany({
    where: { eventId, status: "APPROVED", transfer: { is: { personId: { in: marked } } } },
    orderBy: { decidedAt: "asc" },
    select: { transfer: { select: { personId: true } }, fromRegistration: { select: { status: true } } },
  });
  return marked.filter((personId) => {
    const first = moves.find((move) => move.transfer.personId === personId);
    return SEATED_STATUSES.some((status) => status === first?.fromRegistration?.status);
  });
}

/**
 * The people (of `personIds`) who already have a counted coach row on another submitted or confirmed team of this club for
 * this event: a coach row for them on a new team is not counted (#2080). Run inside the caller's transaction.
 */
export async function coachesCountedElsewhere(
  tx: Pick<Tx, "registrationAttendee">,
  input: { eventId: string; organizationId: string; personIds: readonly string[]; excludeRegistrationId?: string },
): Promise<Set<string>> {
  if (input.personIds.length === 0) return new Set();
  const rows = await tx.registrationAttendee.findMany({
    where: {
      eventId: input.eventId,
      personId: { in: [...input.personIds] },
      countsForEvent: true,
      ...(input.excludeRegistrationId ? { registrationId: { not: input.excludeRegistrationId } } : {}),
      registration: { status: { in: [...SEATED_STATUSES] }, clubRegistration: { is: { organizationId: input.organizationId } } },
    },
    select: { personId: true, profileSnapshot: true },
  });
  return new Set(rows.filter((row) => isCoachSnapshot(row.profileSnapshot)).map((row) => row.personId));
}

/** Answers to price one registration on, when the caller is saving new ones (an edit writes its operation row afterwards). */
export type SharedCoachPricingAnswers = { registrationId: string; responses: Record<string, unknown>; pricingDate: string };

/** What one registration's total is with this set of its attendees counted, priced the way the amendment engine prices it. */
function pricedTotalCents(
  registration: ReconcileRegistration,
  counted: ReadonlySet<string>,
  answers: SharedCoachPricingAnswers | undefined,
): number | null {
  const submission = registration.publicFormSubmission;
  if (!submission) return null;
  const parsed = registrationFormDefinitionSchema.safeParse(submission.formVersion.definition);
  if (!parsed.success) return null;
  let registrationResponses: Record<string, unknown>;
  let pricingDate: string;
  if (answers && answers.registrationId === registration.id) {
    registrationResponses = answers.responses;
    pricingDate = answers.pricingDate;
  } else {
    // The latest amendment's answers and pricing date, else the original submission's: the same source the amendment engine reads.
    const latest = record(registration.operations[0]?.afterSnapshot);
    const latestResponses = record(latest.registrationResponses);
    registrationResponses = Object.keys(latestResponses).length > 0 ? latestResponses : record(submission.responses);
    const latestPricing = record(latest.pricingSnapshot);
    const pricingSnapshot = Object.keys(latestPricing).length > 0 ? latestPricing : record(submission.pricingSnapshot);
    pricingDate = typeof pricingSnapshot.pricingDate === "string" ? pricingSnapshot.pricingDate : submission.createdAt.toISOString().slice(0, 10);
  }
  const unpriced = new Set<number>();
  registration.attendees.forEach((attendee, index) => {
    if (!counted.has(attendee.id)) unpriced.add(index);
  });
  return calculateRosterTotal(
    parsed.data,
    registrationResponses,
    registration.attendees.map((attendee) => record(attendee.formResponses)),
    pricingDate,
    unpriced,
  ).totalCents;
}

const reconcileRegistrationSelect = {
  id: true,
  confirmationCode: true,
  totalAmount: true,
  submittedAt: true,
  createdAt: true,
  payments: { where: { status: "SUCCEEDED" as const }, select: { amount: true, refunds: { where: { status: "SUCCEEDED" as const }, select: { amount: true } } } },
  operations: { where: { type: "AMENDMENT" as const }, orderBy: { createdAt: "desc" as const }, take: 1, select: { afterSnapshot: true } },
  publicFormSubmission: { select: { responses: true, pricingSnapshot: true, createdAt: true, formVersion: { select: { definition: true } } } },
  attendees: {
    orderBy: [{ position: "asc" as const }, { createdAt: "asc" as const }],
    select: { id: true, personId: true, profileSnapshot: true, formResponses: true, countsForEvent: true },
  },
} satisfies Prisma.RegistrationSelect;

type ReconcileRegistration = Prisma.RegistrationGetPayload<{ select: typeof reconcileRegistrationSelect }>;

export type SharedCoachSeatChange = {
  registrationId: string;
  attendeeId: string;
  personId: string;
  countsForEvent: boolean;
};

export type SharedCoachRepricing = { registrationId: string; previousTotalCents: number; totalCents: number };

export type ReconcileSharedCoachSeatsInput = {
  eventId: string;
  organizationId: string;
  actorUserId?: string;
  actorAccountId?: string;
  /**
   * Rows that have just joined the club's seated teams: a registration just promoted from the waitlist or reinstated, or
   * rows just added or given to a new person. They give way to a seat the coach already holds on a seated team.
   */
  incoming?: { registrationIds?: Iterable<string>; attendeeIds?: Iterable<string> };
  /**
   * People whose seat may move but whose charge stays where it is: a member being moved between clubs, whose base price stays
   * on their old registration until staff adjust (the transfer rule), so their charge is never added a second time.
   */
  unrepricedPersonIds?: Iterable<string>;
  /** The answers being saved for one registration, priced on in place of its last stored ones. */
  registrationAnswers?: SharedCoachPricingAnswers;
};

type RegistrationPlan = {
  registration: ReconcileRegistration;
  touched: ReconcileRegistration["attendees"];
  previousTotalCents: number;
  totalCents: number;
};

/**
 * Settles where each coach of one club counts for an event that lets a club register several teams (#2080), inside the
 * caller's transaction, after whatever changed the club's teams (a submit, an edit, a substitution, a transfer, a cancel or a
 * reinstatement). Flags each coach's row by `decideSharedCoachSeats`: a seat and charge a seated team already holds never
 * move, so incoming rows give way to it, and only a coach left with no counted row is counted on their earliest seated team.
 * Every team whose counted people changed is repriced by exactly the difference those people make to its form price, with a
 * ledger entry and an audit row. A lower total never falls below what the team has paid: that refuses the change before
 * anything is written, so the caller can roll back or skip. Does nothing on an event without several teams per club.
 */
export async function reconcileSharedCoachSeats(
  tx: Tx,
  input: ReconcileSharedCoachSeatsInput,
): Promise<{ changes: SharedCoachSeatChange[]; repriced: SharedCoachRepricing[] }> {
  const nothing = { changes: [] as SharedCoachSeatChange[], repriced: [] as SharedCoachRepricing[] };
  const settings = await getTeamSettings(input.eventId, tx);
  if (!settings?.allowMultipleTeams) return nothing;

  const registrations = await tx.registration.findMany({
    where: { eventId: input.eventId, status: { in: [...SEATED_STATUSES] }, clubRegistration: { is: { organizationId: input.organizationId } } },
    select: reconcileRegistrationSelect,
  });
  const incomingRegistrations = new Set(input.incoming?.registrationIds ?? []);
  const incomingAttendees = new Set(input.incoming?.attendeeIds ?? []);
  const unrepricedPeople = new Set(input.unrepricedPersonIds ?? []);
  const rows: SharedCoachRow[] = registrations.flatMap((registration) => registration.attendees.map((attendee) => ({
    rowId: attendee.id,
    personId: attendee.personId,
    registrationId: registration.id,
    submittedAt: registration.submittedAt ?? registration.createdAt,
    coach: isCoachSnapshot(attendee.profileSnapshot),
    countsForEvent: attendee.countsForEvent,
    incoming: incomingRegistrations.has(registration.id) || incomingAttendees.has(attendee.id),
  })));
  const flips = sharedCoachSeatChanges(rows);
  if (flips.length === 0) return nothing;

  // A seat that moves again keeps the mark: the charge it arrived without is still on the other registration.
  for (const personId of await peopleChargedElsewhere(tx, input.eventId, input.organizationId, [...new Set(flips.map((flip) => flip.row.personId))])) {
    unrepricedPeople.add(personId);
  }

  const flipByRow = new Map(flips.map((flip) => [flip.row.rowId, flip.countsForEvent]));
  const changes: SharedCoachSeatChange[] = flips.map((flip) => ({
    registrationId: flip.row.registrationId,
    attendeeId: flip.row.rowId,
    personId: flip.row.personId,
    countsForEvent: flip.countsForEvent,
  }));

  // Every new total is worked out and checked against what was paid before anything is written.
  const plans: RegistrationPlan[] = [];
  for (const registration of registrations) {
    const touched = registration.attendees.filter((attendee) => flipByRow.has(attendee.id));
    if (touched.length === 0) continue;
    const before = new Set(registration.attendees.filter((attendee) => attendee.countsForEvent).map((attendee) => attendee.id));
    const afterPriced = new Set(registration.attendees.filter((attendee) => (
      unrepricedPeople.has(attendee.personId) ? attendee.countsForEvent : flipByRow.get(attendee.id) ?? attendee.countsForEvent
    )).map((attendee) => attendee.id));
    const beforeCents = pricedTotalCents(registration, before, input.registrationAnswers);
    const afterCents = pricedTotalCents(registration, afterPriced, input.registrationAnswers);
    const deltaCents = beforeCents === null || afterCents === null ? 0 : afterCents - beforeCents;
    const previousTotalCents = cents(registration.totalAmount);
    const totalCents = Math.max(previousTotalCents + deltaCents, 0);
    const paidCents = registration.payments.reduce((total, payment) => (
      total + cents(payment.amount) - payment.refunds.reduce((sum, refund) => sum + cents(refund.amount), 0)
    ), 0);
    if (totalCents < previousTotalCents && totalCents < paidCents) {
      throw new ClubTeamError(
        "SHARED_COACH_PAID",
        `This change would move a coach's charge off team registration ${registration.confirmationCode}, which has already paid more than its new total. Record the refund or adjustment in Payments first, then try again.`,
      );
    }
    plans.push({ registration, touched, previousTotalCents, totalCents });
  }

  const repriced: SharedCoachRepricing[] = [];
  let ledgerActorSnapshot: LedgerActor | null = null;
  const actorForLedger = async () => {
    if (ledgerActorSnapshot) return ledgerActorSnapshot;
    ledgerActorSnapshot = input.actorUserId
      ? await staffLedgerActor(tx, input.actorUserId)
      : input.actorAccountId
        ? ledgerActor("ATTENDEE_ACCOUNT", input.actorAccountId, null)
        : systemActor("Shared coach seats");
    return ledgerActorSnapshot;
  };

  for (const { registration, touched, previousTotalCents, totalCents } of plans) {
    for (const attendee of touched) {
      await tx.registrationAttendee.update({ where: { id: attendee.id }, data: { countsForEvent: flipByRow.get(attendee.id) } });
    }
    const names = touched.map((attendee) => {
      const snapshot = record(attendee.profileSnapshot);
      return [snapshot.firstName, snapshot.lastName].filter((part) => typeof part === "string" && part).join(" ") || "A coach";
    });
    const counted = touched.every((attendee) => flipByRow.get(attendee.id));
    const audit = await writeAuditLog({
      eventId: input.eventId,
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
      action: "CLUB_TEAM_SHARED_COACH_SEAT",
      entityType: "Registration",
      entityId: registration.id,
      summary: `${names.join(", ")} ${counted ? "now counted on" : "now counted with another team, not on"} team registration ${registration.confirmationCode}. Total ${previousTotalCents / 100} to ${totalCents / 100}.`,
      metadata: {
        attendees: touched.map((attendee) => ({
          attendeeId: attendee.id,
          countsForEvent: flipByRow.get(attendee.id) === true,
          // Read by attendance reconciliation: a seat that arrived without its charge is not priced here.
          chargeLeftInPlace: unrepricedPeople.has(attendee.personId),
        })),
        previousTotalCents,
        totalCents,
        ...(touched.some((attendee) => unrepricedPeople.has(attendee.personId)) ? { chargeLeftInPlace: true } : {}),
        ...(input.actorAccountId ? { actorAccountId: input.actorAccountId } : {}),
      } as Prisma.InputJsonValue,
    }, tx);
    if (totalCents !== previousTotalCents) {
      await tx.registration.update({ where: { id: registration.id }, data: { totalAmount: totalCents / 100 } });
      const delta = amendmentDeltaEntry(previousTotalCents, totalCents);
      if (delta) {
        await appendLedgerEntry(tx, {
          eventId: input.eventId,
          registrationId: registration.id,
          kind: delta.kind,
          amountCents: delta.amountCents,
          currency: "USD",
          pricingSnapshot: { previousTotalCents, totalCents, deltaCents: delta.amountCents },
          sourceType: "SHARED_COACH_SEAT",
          sourceId: audit.id,
          origin: "LIVE",
          actor: await actorForLedger(),
          reason: null,
        });
      }
      repriced.push({ registrationId: registration.id, previousTotalCents, totalCents });
    }
  }
  return { changes, repriced };
}

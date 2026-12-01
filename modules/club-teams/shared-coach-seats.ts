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

/** What one registration's total is with this set of its attendees counted, priced the way the amendment engine prices it. */
function pricedTotalCents(
  registration: ReconcileRegistration,
  attendees: ReadonlyArray<{ id: string; formResponses: unknown }>,
  counted: ReadonlySet<string>,
): number | null {
  const submission = registration.publicFormSubmission;
  if (!submission) return null;
  const parsed = registrationFormDefinitionSchema.safeParse(submission.formVersion.definition);
  if (!parsed.success) return null;
  // The latest amendment's answers and pricing date, else the original submission's: the same source the amendment engine reads.
  const latest = record(registration.operations[0]?.afterSnapshot);
  const latestResponses = record(latest.registrationResponses);
  const registrationResponses = Object.keys(latestResponses).length > 0 ? latestResponses : record(submission.responses);
  const latestPricing = record(latest.pricingSnapshot);
  const pricingSnapshot = Object.keys(latestPricing).length > 0 ? latestPricing : record(submission.pricingSnapshot);
  const pricingDate = typeof pricingSnapshot.pricingDate === "string" ? pricingSnapshot.pricingDate : submission.createdAt.toISOString().slice(0, 10);
  const unpriced = new Set<number>();
  attendees.forEach((attendee, index) => {
    if (!counted.has(attendee.id)) unpriced.add(index);
  });
  return calculateRosterTotal(parsed.data, registrationResponses, attendees.map((attendee) => record(attendee.formResponses)), pricingDate, unpriced).totalCents;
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

/**
 * Settles where each coach of one club counts for an event that lets a club register several teams (#2080), inside the
 * caller's transaction, after whatever changed the club's teams (a submit, an edit, a substitution, a transfer, a cancel or a
 * reinstatement). Flags each coach's row by `decideSharedCoachSeats` and reprices every team whose counted people changed by
 * exactly the difference those people make to its form price, with a ledger entry and an audit row. A lower total never falls
 * below what the team has paid: that refuses the change, so the save that caused it rolls back. Does nothing on an event
 * without several teams per club.
 */
export async function reconcileSharedCoachSeats(
  tx: Tx,
  input: { eventId: string; organizationId: string; actorUserId?: string; actorAccountId?: string },
): Promise<{ changes: SharedCoachSeatChange[]; repriced: SharedCoachRepricing[] }> {
  const nothing = { changes: [] as SharedCoachSeatChange[], repriced: [] as SharedCoachRepricing[] };
  const settings = await getTeamSettings(input.eventId, tx);
  if (!settings?.allowMultipleTeams) return nothing;

  const registrations = await tx.registration.findMany({
    where: { eventId: input.eventId, status: { in: [...SEATED_STATUSES] }, clubRegistration: { is: { organizationId: input.organizationId } } },
    select: reconcileRegistrationSelect,
  });
  const rows: SharedCoachRow[] = registrations.flatMap((registration) => registration.attendees.map((attendee) => ({
    rowId: attendee.id,
    personId: attendee.personId,
    registrationId: registration.id,
    submittedAt: registration.submittedAt ?? registration.createdAt,
    coach: isCoachSnapshot(attendee.profileSnapshot),
    countsForEvent: attendee.countsForEvent,
  })));
  const flips = sharedCoachSeatChanges(rows);
  if (flips.length === 0) return nothing;

  const flipByRow = new Map(flips.map((flip) => [flip.row.rowId, flip.countsForEvent]));
  const changes: SharedCoachSeatChange[] = flips.map((flip) => ({
    registrationId: flip.row.registrationId,
    attendeeId: flip.row.rowId,
    personId: flip.row.personId,
    countsForEvent: flip.countsForEvent,
  }));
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

  for (const registration of registrations) {
    const touched = registration.attendees.filter((attendee) => flipByRow.has(attendee.id));
    if (touched.length === 0) continue;
    for (const attendee of touched) {
      await tx.registrationAttendee.update({ where: { id: attendee.id }, data: { countsForEvent: flipByRow.get(attendee.id) } });
    }
    const before = new Set(registration.attendees.filter((attendee) => attendee.countsForEvent).map((attendee) => attendee.id));
    const after = new Set(registration.attendees.filter((attendee) => flipByRow.get(attendee.id) ?? attendee.countsForEvent).map((attendee) => attendee.id));
    const beforeCents = pricedTotalCents(registration, registration.attendees, before);
    const afterCents = pricedTotalCents(registration, registration.attendees, after);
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
    const names = touched.map((attendee) => {
      const snapshot = record(attendee.profileSnapshot);
      return [snapshot.firstName, snapshot.lastName].filter((part) => typeof part === "string" && part).join(" ") || "A coach";
    });
    const audit = await writeAuditLog({
      eventId: input.eventId,
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
      action: "CLUB_TEAM_SHARED_COACH_SEAT",
      entityType: "Registration",
      entityId: registration.id,
      summary: `${names.join(", ")} ${touched.every((attendee) => flipByRow.get(attendee.id)) ? "now counted and charged on" : "now counted with another team, not on"} team registration ${registration.confirmationCode}. Total ${previousTotalCents / 100} to ${totalCents / 100}.`,
      metadata: {
        attendees: touched.map((attendee) => ({ attendeeId: attendee.id, countsForEvent: flipByRow.get(attendee.id) === true })),
        previousTotalCents,
        totalCents,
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

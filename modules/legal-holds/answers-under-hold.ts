import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * Legal holds and health-type form answers (#2140). A hold (`HealthSnapshotHold`, placed on a person or an event) keeps
 * sealed health copies and also the health-type answers on registrations and club forms for that person or event: nothing
 * that deletes or clears those answers may run while one is active. This file reads holds only; it never reads an answer.
 */

type HoldClient = Pick<PrismaClient, "healthSnapshotHold"> | Pick<Prisma.TransactionClient, "healthSnapshotHold">;

export type ActiveHoldTargets = { personIds: Set<string>; eventIds: Set<string> };

/** The people and events under an active hold. Ids only. */
export async function loadActiveHoldTargets(client: HoldClient): Promise<ActiveHoldTargets> {
  const holds = await client.healthSnapshotHold.findMany({ where: { liftedAt: null }, select: { scope: true, personId: true, eventId: true } });
  const personIds = new Set<string>();
  const eventIds = new Set<string>();
  for (const hold of holds) {
    if (hold.scope === "PERSON" && hold.personId) personIds.add(hold.personId);
    if (hold.scope === "EVENT" && hold.eventId) eventIds.add(hold.eventId);
  }
  return { personIds, eventIds };
}

/** Whether answers for this person at this event are protected by an active hold (a hold on the person, or on the event). */
export function answersHeld(targets: ActiveHoldTargets, subject: { personId?: string | null; eventId?: string | null }) {
  return Boolean((subject.personId && targets.personIds.has(subject.personId)) || (subject.eventId && targets.eventIds.has(subject.eventId)));
}

/** True when this person has an active hold. */
export async function personUnderActiveHold(client: HoldClient, personId: string) {
  return (await client.healthSnapshotHold.count({ where: { liftedAt: null, scope: "PERSON", personId } })) > 0;
}

type FormPeople = {
  rosterMember?: { personId: string | null } | null;
  rosterActionMember?: { personId: string | null } | null;
  uploads?: ReadonlyArray<{ personIds: string[] | null }> | null;
};

/**
 * The people a club form (with its files, #2361) is about: the member it was filled in for, the member it was added to
 * the roster as, and the ids stored on its files, which stay after a roster removal or transfer.
 */
export function clubFormPeople(form: FormPeople | null | undefined): string[] {
  const ids = [form?.rosterMember?.personId, form?.rosterActionMember?.personId, ...(form?.uploads ?? []).flatMap((upload) => upload.personIds ?? [])];
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

/** True when any of these people has an active hold. */
export async function anyPersonUnderActiveHold(client: HoldClient, personIds: readonly string[]) {
  for (const personId of personIds) if (await personUnderActiveHold(client, personId)) return true;
  return false;
}

/**
 * Whether a club form is kept by a hold: it has sensitive answers and the member it belongs to has an active person
 * hold, or it has files (#2361) and any person it is about does. Run inside the deleting transaction.
 */
export async function clubFormAnswersUnderHold(tx: Prisma.TransactionClient, submissionId: string) {
  // A hold placed at the same moment either lands before this read or waits for the deleting transaction to finish.
  await tx.$executeRaw`LOCK TABLE "HealthSnapshotHold" IN SHARE MODE`;
  const submission = await tx.clubFormSubmission.findUnique({
    where: { id: submissionId },
    select: {
      hasSensitiveAnswers: true,
      rosterMember: { select: { personId: true } },
      rosterActionMember: { select: { personId: true } },
      uploads: { select: { personIds: true } },
    },
  });
  if (!submission) return false;
  if ((submission.uploads?.length ?? 0) > 0) return anyPersonUnderActiveHold(tx, clubFormPeople(submission));
  const personId = submission.rosterMember?.personId;
  if (!submission.hasSensitiveAnswers || !personId) return false;
  return personUnderActiveHold(tx, personId);
}

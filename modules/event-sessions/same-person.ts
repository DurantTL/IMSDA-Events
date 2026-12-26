import type { Prisma } from "@prisma/client";

/**
 * A corrected name can give the same human a new Person row. Inside `change`, the database keeps this attendee row's
 * session sign-ups (#207) instead of removing them as it does when someone else takes the place.
 */
export async function keepSessionSignups<T>(tx: Prisma.TransactionClient, attendeeId: string, change: () => Promise<T>) {
  await tx.$executeRaw`SELECT set_config('event_sessions.same_person_attendee', ${attendeeId}, true)`;
  const result = await change();
  await tx.$executeRaw`SELECT set_config('event_sessions.same_person_attendee', '', true)`;
  return result;
}

/** Someone else had taken the place and the row is now named back: that person's sign-ups don't go with the name. */
export async function dropSessionSignups(tx: Prisma.TransactionClient, attendeeId: string) {
  await tx.$executeRaw`SELECT "event_session_signup_drop"(NULL, ${attendeeId}, 'Removed a session sign-up: another person took the place.')`;
}

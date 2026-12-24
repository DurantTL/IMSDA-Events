import type { PrismaClient } from "@prisma/client";

/**
 * Runs `save` while another transaction holds the registration with an unsaved answer on one attendee, then commits that
 * answer. Returns the attendee's answers afterwards: a save that merges onto current answers keeps both.
 */
export async function saveDuringHeldEdit(
  prisma: PrismaClient,
  input: { registrationId: string; attendeeId: string },
  save: () => Promise<unknown>,
) {
  let held!: () => void;
  let release!: () => void;
  const isHeld = new Promise<void>((resolve) => { held = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const edit = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Registration" WHERE "id" = ${input.registrationId} FOR UPDATE`;
    const attendee = await tx.registrationAttendee.findUniqueOrThrow({ where: { id: input.attendeeId }, select: { formResponses: true } });
    await tx.registrationAttendee.update({
      where: { id: input.attendeeId },
      data: { formResponses: { ...(attendee.formResponses as Record<string, string>), held_note: "kept" } },
    });
    held();
    await gate;
  }, { timeout: 15_000 });
  await isHeld;
  const saving = save();
  await new Promise((resolve) => setTimeout(resolve, 500));
  release();
  await Promise.all([edit, saving]);
  const after = await prisma.registrationAttendee.findUniqueOrThrow({ where: { id: input.attendeeId }, select: { formResponses: true } });
  return after.formResponses as Record<string, unknown>;
}

import type { Prisma } from "@prisma/client";
import { isSerializationFailure } from "@/lib/prisma-errors";

export type InviteContacts = {
  /** The club help address from Platform settings, for questions about the club or the role. */
  youthEmail: string | null;
  /** The email help address from Platform settings, for trouble signing in. */
  helpEmail: string | null;
};

const CONTACT_ADDRESS = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

/**
 * The addresses an invite or account email gives for questions, from Platform settings: the club help address and the
 * email help address. A blank or malformed value is left out, and with none set the email names a department instead.
 * A read failure sends the email without them, except a write conflict, which ends the caller's transaction and so goes
 * on to the caller's retry like the branding read does.
 */
export async function loadInviteContacts(db: { platformSettings?: Pick<Prisma.TransactionClient["platformSettings"], "findUnique"> }): Promise<InviteContacts> {
  const none = { youthEmail: null, helpEmail: null };
  if (!db.platformSettings) return none;
  try {
    const row = await db.platformSettings.findUnique({ where: { id: "platform" }, select: { clubHelpEmail: true, emailHelpEmail: true } });
    const clean = (value: string | null | undefined) => {
      const trimmed = value?.trim() ?? "";
      return CONTACT_ADDRESS.test(trimmed) ? trimmed : null;
    };
    return { youthEmail: clean(row?.clubHelpEmail), helpEmail: clean(row?.emailHelpEmail) };
  } catch (error) {
    if (isSerializationFailure(error)) throw error;
    return none;
  }
}

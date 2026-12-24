import type { Prisma, PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { AccessDeniedError } from "@/modules/access/authorization";
import { isUnionOnlyClubsAdministrator } from "@/modules/access/club-event-access";

/**
 * What the Union Admin role (#2365) does not include within the Clubs Administrator work: giving a club's director,
 * deputy or registrar role, or the Area Coordinator role, by hand, and approving their own request. A system
 * administrator or someone holding the Clubs Administrator role in their own right is not limited. Checked in the
 * modules that write, so every route shares it.
 */
export const UNION_ROLE_HANDOUT_MESSAGE =
  "The Union Admin role can't give club director, deputy, registrar or Area Coordinator roles. Ask a system administrator or the Clubs Administrator.";
export const UNION_OWN_REQUEST_MESSAGE =
  "You can't approve a request from your own account or email. Ask a system administrator or the Clubs Administrator.";

/** The club roles this limit covers: every one that opens a roster. */
export const UNION_LIMITED_CLUB_ROLES: readonly string[] = ["DIRECTOR", "DEPUTY", "REGISTRAR"];

export async function requireMayHandOutClubRoles(actorUserId: string, client: Prisma.TransactionClient | PrismaClient = getPrisma()) {
  if (await isUnionOnlyClubsAdministrator(actorUserId, client)) {
    throw new AccessDeniedError(UNION_ROLE_HANDOUT_MESSAGE, 403, "PERMISSION_DENIED");
  }
}

export async function requireMayApproveForEmails(actorUserId: string, emails: readonly string[], client: PrismaClient | Prisma.TransactionClient = getPrisma()) {
  if (!(await isUnionOnlyClubsAdministrator(actorUserId, client))) return;
  const user = await client.user.findUnique({ where: { id: actorUserId }, select: { email: true, attendeeAccount: { select: { email: true } } } });
  const own = new Set([user?.email, user?.attendeeAccount?.email].filter(Boolean).map((email) => email!.trim().toLowerCase()));
  if (emails.some((email) => own.has(email.trim().toLowerCase()))) {
    throw new AccessDeniedError(UNION_OWN_REQUEST_MESSAGE, 403, "PERMISSION_DENIED");
  }
}

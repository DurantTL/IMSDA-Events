import "server-only";

import { cookies } from "next/headers";
import { getPrisma } from "@/lib/prisma";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { isAttendeeSessionIdle } from "@/modules/attendee-accounts/session-store";
import { attendeeSessionCookie } from "@/modules/security/session-cookies";
import { youthState } from "@/modules/youth-accounts/domain";
import { isYouthAccountHeld, youthAccountsEnabled, youthGateSelect } from "@/modules/youth-accounts/gate";

/**
 * The signed-in youth whose account is held, or null. The one reader of a held session: everything else gets nobody
 * from `getCurrentAttendee`. It serves the waiting page and its resend, and returns nothing beyond the person's own.
 */
export async function getYouthHold(now = new Date()) {
  const token = attendeeSessionCookie.read(await cookies());
  if (!token) return null;
  const session = await getPrisma().attendeeSession.findUnique({
    where: { tokenHash: hashOpaqueToken(token) },
    select: {
      expiresAt: true,
      revokedAt: true,
      lastSeenAt: true,
      account: {
        select: {
          id: true,
          status: true,
          emailVerifiedAt: true,
          disabledAt: true,
          email: true,
          youthAccount: { select: { id: true, organizationId: true, parentEmail: true, ...youthGateSelect } },
        },
      },
    },
  });
  const account = session?.account;
  if (
    !session || session.revokedAt || session.expiresAt <= now || isAttendeeSessionIdle(session.lastSeenAt, now)
    || !account || account.disabledAt || account.status !== "ACTIVE" || !account.emailVerifiedAt
    || !account.youthAccount || !(await isYouthAccountHeld(account.youthAccount, now))
  ) {
    return null;
  }
  const enabled = await youthAccountsEnabled();
  return {
    accountId: account.id,
    email: account.email,
    youthAccountId: account.youthAccount.id,
    organizationId: account.youthAccount.organizationId,
    parentEmail: account.youthAccount.parentEmail ?? "",
    /** "UNAVAILABLE" while the feature is off. */
    state: enabled ? youthState(account.youthAccount) : ("UNAVAILABLE" as const),
  };
}

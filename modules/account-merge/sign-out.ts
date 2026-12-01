import "server-only";

import { cookies } from "next/headers";
import { logError } from "@/lib/logger";
import { getCurrentSession } from "@/modules/access/current-session";
import { revokeDatabaseSession } from "@/modules/access/session-store";
import {
  ATTENDEE_PENDING_COOKIE_NAME,
  revokeAttendeeSession,
} from "@/modules/attendee-accounts/session-store";
import { attendeeSessionCookie, staffSessionCookie } from "@/modules/security/session-cookies";
import { endActiveActAsOnSignOut } from "@/modules/organizations/staff-act-as";

/**
 * Signing out (#1092), shared by `POST /api/auth/logout` and
 * `POST /api/attendee/sign-out`.
 *
 * Either route ends BOTH sessions this browser holds: the staff session and the attendee session,
 * and clears both sets of cookies. Only the sessions named by this browser's
 * own cookies are revoked, by token. Nothing is revoked by user or account, so
 * the person's other devices stay signed in.
 *
 * An active act-as is ended first (#442), keyed by the staff session id, which
 * is read before that session is revoked.
 */

function expire(cookieStore: Awaited<ReturnType<typeof cookies>>, name: string) {
  cookieStore.set(name, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

/**
 * Returns false when a session revoke failed. Every step is attempted on its own
 * and all cookies are expired regardless, so an error
 * on one side never leaves the other signed in; the caller answers 500 afterwards.
 */
export async function signOutThisBrowser(): Promise<boolean> {
  const cookieStore = await cookies();
  let revokeFailed = false;

  try {
    try {
      // Resolved before the session is revoked, since act-as is keyed by this session's id.
      const { sessionId } = await getCurrentSession();
      if (sessionId) await endActiveActAsOnSignOut(sessionId);
    } catch (error) {
      logError("Ending act-as at sign-out failed", error);
    }
    try {
      await revokeDatabaseSession(staffSessionCookie.read(cookieStore));
    } catch (error) {
      revokeFailed = true;
      logError("The staff session could not be revoked at sign-out", error);
    }
    try {
      await revokeAttendeeSession(attendeeSessionCookie.read(cookieStore));
    } catch (error) {
      revokeFailed = true;
      logError("The attendee session could not be revoked at sign-out", error);
    }
  } finally {
    staffSessionCookie.clear(cookieStore);
    attendeeSessionCookie.clear(cookieStore);
    expire(cookieStore, ATTENDEE_PENDING_COOKIE_NAME);
  }
  return !revokeFailed;
}

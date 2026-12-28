import Link from "next/link";
import { UiWord } from "@/components/i18n/shared-words";
import { KeyRound, LayoutDashboard, LogIn, UserRound } from "lucide-react";

// Kept here (not imported from the server-only module) so this stays presentational.
// `/select-event` is the role-aware staff landing: a system administrator goes on to /admin,
// no events to /no-access, one event to its workspace, several to the picker. The `staff=1` intent is
// needed so /sign-in shows the form to an attendee session instead of sending it on to /account.
export const STAFF_SIGN_IN_HREF = "/sign-in?staff=1";
/**
 * Where "Staff workspace" opens (#1839): staff Home, which every staff account can open. `/overview` sent staff with
 * no event (a Site content editor, say) to "No event access" from a link they were shown.
 */
export const STAFF_HOME_HREF = "/home";
export const PUBLIC_SIGN_IN_HREF = "/sign-in";

/**
 * The session links in the public site header (#1009). Presentational only:
 * `PublicHeaderSessionLinks` reads the sessions.
 * Nobody signed in: "Sign in" (to `/sign-in`, the one sign-in for staff and registrants). A staff
 * session: "Staff workspace". An attendee session: "My account". These are
 * links only; `/home` and `/account` check access themselves.
 */
export function PublicHeaderLinks({
  staffSignedIn,
  attendeeSignedIn,
  staffTimedOut = false,
}: {
  staffSignedIn: boolean;
  attendeeSignedIn: boolean;
  /** (#1092) Signed in as an attendee linked to a staff user whose staff side timed out: shows "Staff sign-in". */
  staffTimedOut?: boolean;
}) {
  if (!staffSignedIn && !attendeeSignedIn) {
    return (
      <Link className="text-button" href={PUBLIC_SIGN_IN_HREF}>
        <LogIn size={16} aria-hidden="true" /> <span><UiWord text="Sign in" /></span>
      </Link>
    );
  }
  return (
    <>
      {staffSignedIn && (
        <Link className="text-button" href={STAFF_HOME_HREF}>
          <LayoutDashboard size={16} aria-hidden="true" /> <span><UiWord text="Staff workspace" /></span>
        </Link>
      )}
      {attendeeSignedIn && (
        <Link className="text-button" href="/account">
          <UserRound size={16} aria-hidden="true" /> <span><UiWord text="My account" /></span>
        </Link>
      )}
      {!staffSignedIn && attendeeSignedIn && staffTimedOut && (
        <Link className="text-button" href={STAFF_SIGN_IN_HREF}>
          <KeyRound size={16} aria-hidden="true" /> <span><UiWord text="Staff sign-in" /></span>
        </Link>
      )}
    </>
  );
}

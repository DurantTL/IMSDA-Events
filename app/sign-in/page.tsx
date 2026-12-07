import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BackToEventsLink } from "@/components/back-to-events-link";
import { BrandLink } from "@/components/brand-link";
import { FormsHelp } from "@/components/forms-help";
import { LoginForm } from "@/components/login-form";
import { getFormsHelpContact } from "@/modules/system-admin/platform-settings";
import { AttendeeGoogleButton, attendeeSignInErrorMessage } from "@/components/attendee-google-button";
import { CombinedPasskeySignInButton } from "@/components/combined-passkey-sign-in-button";
import { isGoogleSignInConfigured } from "@/integrations/oauth/google";
import { getCurrentSession } from "@/modules/access/current-session";
import { passkeysConfigured as staffPasskeysConfigured } from "@/modules/access/passkeys";
import { resolvePostLoginDestination } from "@/modules/access/post-login-destination";
import { isStaffSessionTimedOutForLinkedAttendee, STAFF_TIMED_OUT_NOTICE } from "@/modules/account-merge/staff-timeout";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { passkeysConfigured as attendeePasskeysConfigured } from "@/modules/attendee-accounts/passkeys";
import { safeReturnTo } from "@/lib/return-to";
import { isStaffLandingTarget, isStaffSideTarget } from "@/modules/access/login-routing";
import { attendeeReturnDestination } from "@/modules/attendee-accounts/return-destination";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";
import { loadBranding } from "@/modules/system-admin/branding";
import { PublicSiteBar } from "@/components/public-site-bar";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const branding = await loadBranding();
  return {
    title: "Sign in",
    description: `Sign in to ${branding.productName}.`,
    robots: { index: false, follow: false },
  };
}

/**
 * The single sign-in (#554, ADR 0013, slice (c)): one form for staff and
 * registrants. It never changes after the email is typed and never says whether
 * an address belongs to staff. `/login` and `/account/sign-in` redirect here (slice (e)).
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; next?: string | string[]; staff?: string | string[] }>;
}) {
  const { error, next: rawNext, staff } = await searchParams;
  // An unsafe `next` (off-site, `//host`, `/api/...`) is dropped here, before the redirects, the form or the buttons see it.
  const next = typeof rawNext === "string" ? safeReturnTo(rawNext, "") || undefined : undefined;
  const session = await getCurrentSession();
  if (session.user) redirect(await resolvePostLoginDestination(session.user, { returnTo: next }));
  // Someone whose staff side idled out (#1092, #1637) arrives here from a staff page, the header's "Staff sign-in"
  // link, or /no-access, still holding a live attendee session (7 days against the staff hour). When the visit is
  // clearly for staff (a staff-side `next`, or the explicit `staff=1` intent) the form shows instead of a bounce to
  // /account, linked or not: there is no other way to a staff sign-in short of signing out. An attendee destination
  // or no hint keeps the old redirect. Neither value becomes a return target beyond `next` itself, so role routing
  // after sign-in is untouched.
  const staffIntent = staff === "1" || isStaffLandingTarget(next);
  const staffTarget = isStaffSideTarget(next) && !attendeeReturnDestination(next, "");
  const wantsStaff = staffTarget || staffIntent;
  if (!wantsStaff && (await getCurrentAttendee()).account) redirect(attendeeReturnDestination(next, "/account"));
  // The notice reads only this browser's own attendee session and its link, never a typed email, so it reveals
  // nothing about any address; an anonymous visitor never sees it.
  const staffTimedOut = wantsStaff ? await isStaffSessionTimedOutForLinkedAttendee() : false;

  const errorMessage = attendeeSignInErrorMessage(typeof error === "string" ? error : undefined);
  const googleAvailable = isGoogleSignInConfigured();
  // One button for both kinds of passkey (#1085); it shows when either side can sign in.
  const [staffPasskeys, attendeePasskeys] = await Promise.all([staffPasskeysConfigured(), attendeePasskeysConfigured()]);
  const passkeysAvailable = staffPasskeys || attendeePasskeys;

  return (
    <>
      <PublicSiteBar />
      <main className="auth-page">
        <section className="auth-card">
          <BackToEventsLink />
          <BrandLink className="auth-brand" wordmark />
          <div className="auth-heading">
            <h1>Sign in</h1>
            <p>Use your email and password. Some accounts will be asked for a second step after the password.</p>
          </div>
          <FormsHelp contact={await getFormsHelpContact()} />
          {staffTimedOut && <p className="form-notice" role="status">{STAFF_TIMED_OUT_NOTICE}</p>}
          {errorMessage && <p className="form-error" role="alert">{errorMessage}</p>}
          {(googleAvailable || passkeysAvailable) && (
            <>
              {passkeysAvailable && <CombinedPasskeySignInButton next={next} label="Sign in with a passkey" />}
              {googleAvailable && <AttendeeGoogleButton label="Sign in with Google" next={next} />}
              <p className="auth-divider"><span>or</span></p>
            </>
          )}
          <LoginForm next={next} securityCheck={await securityCheckConfigForPage()} />
        </section>
      </main>
    </>
  );
}

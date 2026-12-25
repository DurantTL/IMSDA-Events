import { ShieldCheck } from "lucide-react";
import { AttendeeProfileForm } from "@/components/attendee-profile-form";
import { SessionManager } from "@/components/session-manager";
import { MfaManager } from "@/components/mfa-manager";
import { PasskeyManager } from "@/components/passkey-manager";
import { TwoStepRecoveryLink } from "@/components/two-step-recovery-link";
import { getAttendeeMfaStatus } from "@/modules/attendee-accounts/mfa-service";
import { getPasskeySettings } from "@/modules/attendee-accounts/passkeys";
import { listActiveAttendeeSessions } from "@/modules/attendee-accounts/session-store";
import { getAttendeeProfile } from "@/modules/attendee-accounts/profile-service";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import { LeaderDirectoryChoices } from "@/components/leader-directory-choices";
import { getLeaderChoices, isLeaderDirectoryEnabled } from "@/modules/leader-directory/repository";
import { YouthContactChoices } from "@/components/youth-contact-choices";
import { listFamilyChildren } from "@/modules/youth-directory/family-contact";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";
import type { Language } from "@/modules/i18n/translate";

/**
 * The registration (attendee) account's profile and sign-in security, as the
 * `/profile` page's "Registration account" section (#543). It is what the
 * portal's Profile and Security pages showed, loaded the same way; only the
 * account this browser's own attendee session resolved may be passed in.
 */
export async function AttendeeAccountSettings({
  account,
  sessionId,
  language = "en",
}: {
  account: { id: string; verifiedEmail?: string | null; minorYouth?: true };
  sessionId: string | null;
  /** The page's language (#2057): the profile form follows it; sign-in security and consent choices stay English. */
  language?: Language;
}) {
  const english = language === "es" ? "en" : undefined;
  const [profile, mfaStatus, clubs, passkeySettings, sessions, familyChildren] = await Promise.all([
    getAttendeeProfile(account.id),
    getAttendeeMfaStatus(account.id),
    listDirectedClubs(account.id),
    getPasskeySettings(account.id, sessionId),
    // Only this browser's own attendee session can list or sign out the others.
    sessionId ? listActiveAttendeeSessions(account.id, sessionId) : [],
    // Youth director contact (#1685): children whose membership application link went to this verified email. Usually none.
    // A choice for parents; never offered on a youth account under 18.
    mayUseSocialFeatures(account) ? listFamilyChildren(account) : [],
  ]);
  // Any active club leader role (not only a director) can opt out, even while the directory is off (#1707).
  const [leaderChoices, directoryOn] = clubs.length > 0
    ? await Promise.all([getLeaderChoices(account.id), isLeaderDirectoryEnabled()])
    : [null, false];
  const hasTwoStepMethod = passkeySettings.hasAuthenticator || passkeySettings.passkeys.length > 0;

  return (
    <>
      <div className="account-page-body">
        <AttendeeProfileForm email={account.verifiedEmail ?? null} initialProfile={profile} />
      </div>
      {leaderChoices && (
        <div className="account-page-body" lang={english}>
          <LeaderDirectoryChoices directoryOn={directoryOn} email={account.verifiedEmail ?? null} hasPhone={Boolean(profile.phone)} initialChoices={leaderChoices} />
        </div>
      )}
      {familyChildren.length > 0 && (
        <div className="account-page-body" lang={english}>
          <YouthContactChoices initialChildren={familyChildren} />
        </div>
      )}
      <div className={`account-page-body${clubs.length > 0 ? " account-security-grid" : ""}`} id="profile-security">
        <div className="account-security-main" lang={english}>
          <MfaManager
            initialStatus={mfaStatus}
            endpoint="/api/attendee/mfa"
            attendee
            otherMethodAvailable={passkeySettings.available && passkeySettings.passkeys.length > 0}
          />
          {hasTwoStepMethod && <TwoStepRecoveryLink />}
          {/* Passkeys are a second step for opening club rosters, so only club directors manage them. */}
          {clubs.length > 0 && (
            <PasskeyManager
              available={passkeySettings.available}
              hasAuthenticator={passkeySettings.hasAuthenticator}
              initialPasskeys={passkeySettings.passkeys}
              needsConfirmation={passkeySettings.needsConfirmation}
            />
          )}
          {sessionId && <SessionManager
              initialSessions={sessions}
              endpoint="/api/attendee/sessions/sign-out-others"
              method="POST"
              eyebrow="Registration account"
              description="Signed in somewhere you no longer use, or on a phone you lost? Sign out your registration account everywhere else. This device stays signed in."
              signOutLabel="Sign out everywhere else"
              confirmRequest={{
                title: "Sign out everywhere else?",
                body: "Every other phone, tablet and computer signed in to your registration account will be signed out. This device stays signed in.",
                confirmLabel: "Sign out everywhere else",
                destructive: true,
              }}
            />}
        </div>
        {clubs.length > 0 && (
          <section className="public-manage-security-note" lang={english}>
            <ShieldCheck size={20} aria-hidden="true" />
            <div>
              <strong>Why club directors need this</strong>
              <p>
                Club rosters hold young people&apos;s birth dates. Once per sign-in you&apos;ll confirm
                it&apos;s you with your authenticator code or a passkey before your club opens.
              </p>
            </div>
          </section>
        )}
      </div>
    </>
  );
}

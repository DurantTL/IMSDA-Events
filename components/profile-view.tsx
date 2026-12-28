import { ExactValue } from "@/components/exact-value";
import Link from "next/link";
import { AccountAnnouncementBanner } from "@/components/account-announcement-banner";
import { AttendeeAccountSettings } from "@/components/attendee-account-settings";
import { AttendeeSignOutButton } from "@/components/attendee-sign-out-button";
import { ProfilePhotoCard } from "@/components/profile-photo-card";
import { MemberPhotoCard } from "@/components/member-photo-card";
import { MfaManager } from "@/components/mfa-manager";
import { SessionManager } from "@/components/session-manager";
import { SignOutButton } from "@/components/sign-out-button";
import { VerifiedEmailExplainer } from "@/components/verified-email-explainer";
import { StaffPasskeyManager } from "@/components/staff-passkey-manager";
import type { ProfileData } from "@/modules/account-profile/load-profile";
import { AccountPageBanner } from "@/components/account-page-banner";
import { PortalSectionHeading } from "@/components/portal-section-heading";
import { LanguageSwitch } from "@/components/i18n/language-switch";
import { rich } from "@/components/i18n/rich";
import { messageTemplate, translator, type Language } from "@/modules/i18n/translate";

/**
 * The one shared Edit profile view (#543, #646). `/profile` renders it inside
 * the staff workspace shell and `/account/profile` inside the attendee portal,
 * so opening Profile is a navigation within a layout, never a full-page change.
 * Sections follow the sessions that exist (staff, registration account, or
 * both); the two sessions stay separate (ADR 0003) and nothing here joins them.
 */
export function ProfileView({ data, variant, language = "en", languageOffered = false, communityPoints = false }: {
  data: ProfileData;
  variant: "shell" | "portal";
  /** The portal page's language (#2057). The staff workspace view and the security panels stay English. */
  language?: Language;
  languageOffered?: boolean;
  /** Link to the account's own community points page. */
  communityPoints?: boolean;
}) {
  const t = translator(language);
  const english = language === "es" ? "en" : undefined;
  const { staff, attendeeAccount, secondStepPending, mfaStatus, passkeySettings, clubs } = data;
  const inShell = variant === "shell";
  const attendeePhotoCard = data.attendeePhoto && !secondStepPending
    ? (
      <MemberPhotoCard
        addedByName={data.attendeePhoto.addedByName}
        endpoint="/api/attendee/profile/photo"
        mode="own"
        name={data.attendeePhoto.name}
        removedByStaffAt={data.attendeePhoto.removedByStaffAt}
        sharing={data.attendeePhoto.sharing}
        subject={{ kind: "account", id: data.attendeePhoto.accountId }}
        version={data.attendeePhoto.version}
      />
    )
    : null;
  const linkedPhotoCards = secondStepPending
    ? null
    : data.linkedRosterPhotos.map((photo) => (
      <MemberPhotoCard
        addedByName={photo.addedByName}
        endpoint={`/api/attendee/profile/member-photos/${encodeURIComponent(photo.memberId)}`}
        key={photo.memberId}
        mode="linked"
        name={attendeeAccount?.displayName ?? ""}
        subject={{ kind: "roster", id: photo.memberId }}
        version={photo.version}
      />
    ));

  const staffSections = staff && mfaStatus && passkeySettings
    ? (
      <>
        <section aria-labelledby="profile-staff-heading" className="panel profile-staff-card">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Staff account</p>
              <h2 id="profile-staff-heading">{staff.displayName}</h2>
            </div>
            <SignOutButton className="secondary-button" label="Sign out of staff account" />
          </div>
          <dl className="profile-readonly-fields">
            <div>
              <dt>Name</dt>
              <dd>{staff.displayName}</dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>{staff.email}</dd>
            </div>
            {data.linkedAttendee && (
              <div>
                <dt>Registration account</dt>
                <dd>Linked to <ExactValue>{data.linkedAttendee.verifiedEmail}</ExactValue></dd>
              </div>
            )}
          </dl>
          <p className="field-help profile-readonly-note">Your name and email are managed by a system administrator, so they cannot be edited here.</p>
        </section>
        {data.profilePhoto && <ProfilePhotoCard displayName={staff.displayName} photo={data.profilePhoto} />}
        <MfaManager initialStatus={mfaStatus} hasPasskey={passkeySettings.verification.passkey} />
        <StaffPasskeyManager
          available={passkeySettings.available}
          initialPasskeys={passkeySettings.passkeys}
          verification={passkeySettings.verification}
        />
        <SessionManager initialSessions={data.staffSessions} idleTimeoutSeconds={data.sessionIdleTimeoutSeconds} />
      </>
    )
    : null;

  const backLinks = attendeeAccount
    ? (
      <nav aria-label={t("profile.linksLabel")} className="profile-back-links">
        <Link className="secondary-button" href="/account/registrations">{t("profile.myRegistrations")}</Link>
        {communityPoints && <Link className="secondary-button" href="/account/community-points">{t("profile.communityPoints")}</Link>}
        {clubs.length === 1 && (
          <Link className="secondary-button" href={`/account/clubs/${encodeURIComponent(clubs[0].organizationId)}`}>
            {clubs[0].name}
          </Link>
        )}
        {clubs.length > 1 && <Link className="secondary-button" href="/account/clubs">{t("profile.myClubs")}</Link>}
      </nav>
    )
    : null;

  const secondStepNotice = (
    <p className="public-manage-empty">
      {t("profile.confirmStep")}{" "}
      <Link href="/account/two-step">{t("profile.continue")}</Link>
    </p>
  );

  if (inShell) {
    return (
      <section className="page-stack profile-page">
        <div className="page-intro">
          <div>
            <p className="eyebrow">Your account</p>
            <h2>Edit profile</h2>
            <p>Your details, sign-in security and signed-in devices.</p>
          </div>
        </div>
        {staffSections}
        {attendeeAccount && (
          <section aria-labelledby="profile-registration-heading" className="panel profile-shell-attendee">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Registration account</p>
                <h2 id="profile-registration-heading">Registration account</h2>
              </div>
              <AttendeeSignOutButton className="secondary-button" label="Sign out of registration account" />
            </div>
            {!secondStepPending && (
              <AccountAnnouncementBanner accountId={attendeeAccount.id} announcements={data.bannerAnnouncements} />
            )}
            {data.showTwoStepOn && <p className="auth-success" role="status">Two-step sign-in is on.</p>}
            {!secondStepPending && (
              <p className="field-help">
                Signed in as <strong className="profile-account-email" translate="no">{attendeeAccount.verifiedEmail}</strong>. Saved details fill in new registration forms for you.
              </p>
            )}
            {!secondStepPending && attendeeAccount.verifiedEmail && <VerifiedEmailExplainer email={attendeeAccount.verifiedEmail} />}
            {backLinks}
            {attendeePhotoCard}
            {linkedPhotoCards}
            {secondStepPending
              ? secondStepNotice
              : <AttendeeAccountSettings account={attendeeAccount} sessionId={data.sessionId} />}
          </section>
        )}
      </section>
    );
  }

  return (
    <>
      <AccountPageBanner label={t("home.bannerLabel")} title={t("profile.title")}>
        <p>{t("profile.intro")}</p>
      </AccountPageBanner>

      {languageOffered && <div className="account-page-body"><LanguageSwitch offered /></div>}

      {staffSections && <div className="account-page-body profile-portal-staff" lang={english}>{staffSections}</div>}

      {attendeeAccount && (
        <section aria-labelledby="profile-registration-heading" className="profile-account-section">
          <div className="account-page-body">
            <div className="public-manage-card profile-account-card">
              <div className="profile-account-heading-row">
                <PortalSectionHeading eyebrow={t("profile.yourAccount")} id="profile-registration-heading" title={t("profile.registrationAccount")} />
                <div className="profile-account-actions">
                  {backLinks}
                  <AttendeeSignOutButton busyLabel={t("profile.signingOut")} className="secondary-button" label={t("profile.signOut")} />
                </div>
              </div>
              {data.showTwoStepOn && <p className="auth-success" role="status">{t("profile.twoStepOn")}</p>}
              {!secondStepPending && (
                <p className="field-help">
                  {rich(messageTemplate(language, "profile.signedInAs"), { email: <strong className="profile-account-email" translate="no">{attendeeAccount.verifiedEmail}</strong> })}
                </p>
              )}
              {!secondStepPending && attendeeAccount.verifiedEmail && <VerifiedEmailExplainer email={attendeeAccount.verifiedEmail} language={language} />}
            </div>
          </div>
          {(attendeePhotoCard || (linkedPhotoCards && linkedPhotoCards.length > 0)) && <div className="account-page-body" lang={english}>{attendeePhotoCard}{linkedPhotoCards}</div>}
          {secondStepPending
            ? (
              <div className="account-page-body">
                <section className="public-manage-card">{secondStepNotice}</section>
              </div>
            )
            : <AttendeeAccountSettings account={attendeeAccount} language={language} sessionId={data.sessionId} />}
        </section>
      )}
    </>
  );
}

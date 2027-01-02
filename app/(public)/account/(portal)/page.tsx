import { forgetWithinRender } from "@/lib/share-within-render";
import { formatCents } from "@/modules/payments/format-cents";
import type { Metadata } from "next";
import { NavigationLink as Link } from "@/components/navigation-link";
import { Suspense, type CSSProperties } from "react";
import { redirect } from "next/navigation";
import { accountNeedsSecondStep } from "@/modules/attendee-accounts/sign-in-gate";
import { twoStepPathFor } from "@/modules/attendee-accounts/return-destination";
import { ArrowRight, CircleAlert, CircleDollarSign, CircleHelp, GraduationCap, Inbox, ShieldAlert, ShieldCheck, UserRound, UsersRound } from "lucide-react";
import { AccountRegistrationCard } from "@/components/account-registration-card";
import { MyEventStaffing } from "@/components/my-event-staffing";
import { AreaCoordinatorCardSection, AreaCoordinatorCardSkeleton } from "@/components/area-coordinator-card";
import { AreaCoordinatorInviteAccept, ClubInviteAccept } from "@/components/club-invite-accept";
import { InstructorInviteAccept } from "@/components/instructor-invite-accept";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { getAttendeeMfaStatus } from "@/modules/attendee-accounts/mfa-service";
import { accountHasTwoStepOn } from "@/modules/attendee-accounts/two-step-status";
import { accountAmountDue, upcomingRegistrations } from "@/modules/attendee-accounts/account-overview";
import { overviewPrimaryCardId } from "@/modules/attendee-accounts/registration-card";
import { listRegistrationsForVerifiedEmail } from "@/modules/attendee-accounts/registrations-repository";
import { acceptOpenInvitesForAccount, inviteJustAccepted, listInvitesForAccount } from "@/modules/club-imports/invites";
import { accountIsInstructor, listInstructorInvitesForAccount } from "@/modules/honors/instructor-repository";
import { listOwnAssignments } from "@/modules/event-staffing/own-assignments";
import { currentAreaCoordinator } from "@/modules/organizations/area-coordinators";
import { listAreaCoordinatorInvitesForAccount } from "@/modules/organizations/area-coordinator-invites";
import { StaffSignInEndedNotice } from "@/components/staff-signin-ended-notice";
import { staffSignInEndedMarker } from "@/modules/account-merge/staff-timeout";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import { clubDirectorRoleLabels } from "@/modules/organizations/director-grants-domain";
import { logError } from "@/lib/logger";
import { PayPalReturnNotice } from "@/components/paypal-return-notice";
import { AccountInstallCard } from "@/components/account-install-card";
import { AccountPageBanner } from "@/components/account-page-banner";
import { PortalSectionHeading } from "@/components/portal-section-heading";
import styles from "./overview.module.css";
import { HELP_NOTES, SECURITY_NOTES } from "./overview-help";
import { LanguageSwitch } from "@/components/i18n/language-switch";
import { EnglishContent, PageLanguage } from "@/components/i18n/page-language";
import { getPageLanguage } from "@/modules/i18n/server";
import { messageTemplate, translator } from "@/modules/i18n/translate";
import { rich } from "@/components/i18n/rich";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = translator((await getPageLanguage()).language);
  return {
    title: t("home.title"),
    robots: { index: false, follow: false, nocache: true },
  };
}

/** An email address with a break opportunity before "@" and each ".", so a long one wraps at a natural place. */
function emailWithBreaks(email: string) {
  return email.split(/(?=[@.])/).map((part, index) => (index === 0 ? part : <span key={index}><wbr />{part}</span>));
}

/** A side-card help paragraph that reserves the lines it takes in the web font (see overview-help.ts). */
function reservedHelp(lines: number) {
  return { className: `field-help ${styles.reserveHelp}`, style: { "--help-lines": lines } as CSSProperties };
}

/**
 * The account's front page (#1175): a personal greeting, the registrations coming up with one next action each, and a
 * secondary column for the account and help. Everything it shows comes from the existing verified-email match and the
 * existing grants; it adds no new authority.
 */
export default async function AttendeeAccountOverviewPage() {
  await requireAttendeeSignInStep();
  const { account, via, sessionId } = await getCurrentAttendee();
  if (!account) redirect("/account/sign-in");

  // An invited person is added to the club with their invited role as soon as they reach their account with the
  // invited address verified; a failure leaves the invite showing with its Accept button.
  // A youth account under 18 takes no role, so invites are neither accepted nor offered.
  const mayHoldRoles = via === "attendee" && !account.minorYouth;
  if (mayHoldRoles) {
    const secondStep = () => accountNeedsSecondStep(account.id, sessionId);
    // What the sign-in checks said before this load accepted anything.
    const before = await secondStep();
    const accepted = await acceptOpenInvitesForAccount({ id: account.id, verifiedEmail: account.verifiedEmail }).catch((error: unknown) => {
      logError("Automatic club invite acceptance failed", error, { accountId: account.id });
      return [];
    });
    // Two loads can draw this page at once: one may have accepted after this load had already read "no role".
    const roleAdded = accepted.length > 0 || (before === "OK" && await inviteJustAccepted(account.id).catch(() => false));
    // The role just added changes what the sign-in checks and the club list found earlier in this render.
    if (roleAdded) {
      forgetWithinRender("gate-facts:");
      forgetWithinRender("directed-clubs:");
    }
    // A new club role needs two-step sign-in: take them straight to setting it up (the gate sends a signed-in
    // account that still owes the emailed code to that step first, and returns here once done). Someone who chose
    // "Not now" and came back already owed it before this load, so they are left alone.
    if (roleAdded && (await secondStep()) !== "OK") redirect(twoStepPathFor("/account"));
  }

  const [registrationsResult, mfaStatus, clubs, invites, areaInvites, areaCoordinator, instructorInvites, isInstructor, ownStaffing, staffEndedMarker] = await Promise.all([
    // A failed load is its own calm state with a retry: not "no registrations", and not a blank page.
    listRegistrationsForVerifiedEmail(account.verifiedEmail).then(
      (registrations) => ({ ok: true as const, registrations }),
      (error: unknown) => {
        logError("Account overview registrations failed to load", error, { accountId: account.id });
        return { ok: false as const, registrations: [] };
      },
    ),
    getAttendeeMfaStatus(account.id),
    listDirectedClubs(account.id),
    // Only the person themselves may accept, so staff viewing an account don't see them.
    mayHoldRoles ? listInvitesForAccount(account.verifiedEmail, undefined, account.id) : Promise.resolve([]),
    // Area Coordinator invites (#1276), matched and accepted the same way.
    mayHoldRoles ? listAreaCoordinatorInvitesForAccount(account.verifiedEmail) : Promise.resolve([]),
    // Null unless this is the person's own session with an active Area Coordinator grant and second step (#656).
    currentAreaCoordinator(),
    // Honors Weekend instructor invites (#833): like club invites, only the person themselves may accept.
    mayHoldRoles ? listInstructorInvitesForAccount(account.verifiedEmail) : Promise.resolve([]),
    via === "attendee" ? accountIsInstructor(account.id) : Promise.resolve(false),
    // The person's own event staffing assignments (#1678), read only; a failed read shows nothing rather than failing the page.
    listOwnAssignments(account).catch((error: unknown) => {
      logError("Account overview staffing assignments failed to load", error, { accountId: account.id });
      return [];
    }),
    // (#1947) Null unless this is an attendee session linked to a staff account whose staff sign-in has ended. Never throws.
    via === "attendee" ? staffSignInEndedMarker() : Promise.resolve(null),
  ]);
  const { language, offered } = await getPageLanguage();
  const t = translator(language);
  const english = language === "es" ? "en" : undefined;
  const registrations = registrationsResult.registrations;
  const upcoming = upcomingRegistrations(registrations);
  const amountDue = accountAmountDue(registrations);
  // Either method counts: a passkey is enough, so an authenticator app alone is not what this card asks about.
  const twoStepOn = mfaStatus.status === "ACTIVE" || (await accountHasTwoStepOn(account.id));
  const hasWorkspaceCards = Boolean(areaCoordinator) || clubs.length > 0 || Boolean(isInstructor);
  // Exactly one filled primary per screen, in this order: an invite's Accept (when one is showing), else the first
  // card with a View registration (any card when none has one), else Find events in the empty states, else (registrations failed to load) a club
  // director's authenticator prompt. The prompt's wording never changes; only its fill does.
  const inviteShowing = invites.length > 0 || areaInvites.length > 0 || instructorInvites.length > 0;
  const needsAuthenticator = !twoStepOn && clubs.length > 0;
  const cardPrimary = !inviteShowing && upcoming.length > 0;
  const primaryCardId = overviewPrimaryCardId(upcoming);
  const findEventsPrimary = !inviteShowing && registrationsResult.ok && upcoming.length === 0;
  const authenticatorPrimary = needsAuthenticator && !inviteShowing && !registrationsResult.ok;
  const retryPrimary = !inviteShowing && !registrationsResult.ok && !needsAuthenticator;
  // Payable balances count registrations that may have no card here (an ended event still owed): then the line says
  // so and links to the full list, so it never reads as belonging to the cards above it.
  const uncardedDueCount = registrations.filter(
    (registration) => registration.payment.paymentEligible && registration.balanceCents > 0 && !upcoming.includes(registration),
  ).length;
  const uncardedDue = uncardedDueCount > 0;
  // One owing registration and it is the one without a card: name it as past. Any mix says "including".
  const onlyPastDue = uncardedDueCount === 1 && amountDue.registrationCount === 1;
  const dueAmount = <span translate="no">{formatCents(amountDue.totalCents)}</span>;
  // The event's name comes from the English scope ("for Fall Retreat"); several registrations are counted instead.
  const dueKey = amountDue.registrationCount === 1
    ? (onlyPastDue ? "home.due.onePast" : uncardedDue ? "home.due.oneWithPast" : "home.due.one")
    : uncardedDue ? "home.due.manyWithPast" : "home.due.many";
  const dueLine = amountDue.totalCents > 0 && (
    <p className="account-overview-alert attendee-ov-due">
      <CircleDollarSign size={16} aria-hidden="true" />{" "}
      <span>
        {rich(messageTemplate(language, dueKey), {
          amount: dueAmount,
          event: amountDue.scope.replace(/^for /, ""),
          count: amountDue.registrationCount,
        })}
        {uncardedDue && <>. <Link className="empty-state-link" href="/account/registrations">{t("home.seeRegistrations")}</Link></>}
      </span>
    </p>
  );
  const helpSlug = upcoming[0]?.event.slug;
  const helpNote = helpSlug ? HELP_NOTES.withEvent : HELP_NOTES.noEvent;
  const securityNote = twoStepOn ? SECURITY_NOTES.on : clubs.length > 0 ? SECURITY_NOTES.club : SECURITY_NOTES.off;
  const securityKey = twoStepOn ? "home.security.on" : clubs.length > 0 ? "home.security.club" : "home.security.off";

  return (
    <PageLanguage language={language}>
      <AccountPageBanner label={t("home.bannerLabel")} title={rich(messageTemplate(language, "home.hello"), { name: <span translate="no">{account.displayName}</span> })}>
        <p>{t("home.intro")}</p>
      </AccountPageBanner>

      <EnglishContent language={language}><Suspense fallback={null}><PayPalReturnNotice /></Suspense></EnglishContent>

      {account.youthMatched && <p className="inline-notice">{t("home.youthMatched")}</p>}

      <EnglishContent language={language}>
      {invites.length > 0 && <ClubInviteAccept invites={invites} fill="first" />}
      {areaInvites.length > 0 && <AreaCoordinatorInviteAccept invites={areaInvites} fill={invites.length > 0 ? "none" : "first"} />}
      {instructorInvites.length > 0 && <InstructorInviteAccept invites={instructorInvites} fill={invites.length > 0 || areaInvites.length > 0 ? "none" : "first"} />}

      {staffEndedMarker && <StaffSignInEndedNotice marker={staffEndedMarker} />}
      </EnglishContent>
      <div className="attendee-ov-layout">
        <div className="attendee-ov-main">
          <LanguageSwitch offered={offered} />
          <section aria-labelledby="attendee-ov-upcoming">
            <PortalSectionHeading eyebrow={t("home.eventsEyebrow")} id="attendee-ov-upcoming" title={t("home.comingUp")} />
            {!registrationsResult.ok ? (
              <div className="attendee-ov-notice" role="alert">
                <CircleAlert size={20} aria-hidden="true" />
                <div>
                  <strong>{t("home.loadFailed")}</strong>
                  <p>{t("home.loadFailedHelp")}</p>
                  <a className={`${retryPrimary ? "primary-button" : "secondary-button"} attendee-ov-retry`} href="/account">{t("common.tryAgain")}</a>
                </div>
              </div>
            ) : upcoming.length > 0 ? (
              <>
                {dueLine}
                <ul className="attendee-ov-cards">
                  {upcoming.map((registration) => (
                    <AccountRegistrationCard key={registration.id} registration={registration} primary={cardPrimary && registration.id === primaryCardId} viewFallback language={language} />
                  ))}
                </ul>
              </>
            ) : (
              <>
              {dueLine}
              <div className="attendee-ov-empty">
                <Inbox size={22} aria-hidden="true" />
                <div>
                  <h3>{registrations.length === 0 ? t("home.noRegistrations") : t("home.nothingComing")}</h3>
                  <p>
                    {registrations.length === 0
                      ? rich(messageTemplate(language, "home.showUpHere"), { email: <span translate="no">{emailWithBreaks(account.verifiedEmail)}</span> })
                      : t("home.pastListed")}
                  </p>
                  <p className="attendee-ov-empty-links">
                    <Link className={findEventsPrimary ? "primary-button" : "secondary-button"} href="/events">{t("home.findEvents")}</Link>
                    <Link className="empty-state-link" href="/recover-registration">{t("home.findOtherEmail")}</Link>
                  </p>
                </div>
              </div>
              </>
            )}
            {registrationsResult.ok && registrations.length > 0 && (
              <p className="attendee-ov-all">
                <Link className="text-button" href="/account/registrations">
                  {registrations.length > upcoming.length && upcoming.length > 0
                    ? t("home.allRegistrationsCount", { count: registrations.length })
                    : t("home.allRegistrations")}
                  {" "}<ArrowRight size={14} aria-hidden="true" />
                </Link>
              </p>
            )}
          </section>

          <EnglishContent language={language}><MyEventStaffing assignments={ownStaffing} /></EnglishContent>

          {hasWorkspaceCards && (
            <section aria-labelledby="attendee-ov-roles">
              <PortalSectionHeading eyebrow={t("home.title")} id="attendee-ov-roles" title={t("home.otherRoles")} />
              <div className="attendee-ov-roles">
                {areaCoordinator && (
                  <EnglishContent language={language}>
                    <Suspense fallback={<AreaCoordinatorCardSkeleton />}>
                      <AreaCoordinatorCardSection account={areaCoordinator} />
                    </Suspense>
                  </EnglishContent>
                )}

                {clubs.length > 0 && (
                  <section className="public-manage-card account-overview-card">
                    <p className="public-registration-eyebrow"><UsersRound size={15} aria-hidden="true" /> {clubs.length === 1 ? t("home.myClub") : t("home.myClubs")}</p>
                    <ul className="account-overview-list">
                      {clubs.map((club) => (
                        <li key={club.organizationId}>
                          <Link href={`/account/clubs/${club.organizationId}`}>
                            <strong translate="no">{club.name}</strong>
                            <small lang={english}>{clubDirectorRoleLabels[club.role]}</small>
                            <ArrowRight size={15} aria-hidden="true" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                    <p className="field-help">{t("home.clubsHelp")}</p>
                  </section>
                )}

                {isInstructor && (
                  <section className="public-manage-card account-overview-card">
                    <p className="public-registration-eyebrow"><GraduationCap size={15} aria-hidden="true" /> {isInstructor === "tracks" ? t("home.teaching") : t("home.honorsWeekend")}</p>
                    <h3>{t("home.yourClasses")}</h3>
                    <p className="field-help">{isInstructor === "tracks" ? t("home.tracksHelp") : t("home.classesHelp")}</p>
                    <Link className="secondary-button account-overview-link" href="/account/instructor">
                      {t("home.openClasses")} <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                  </section>
                )}
              </div>
            </section>
          )}
        </div>

        <aside className="attendee-ov-side" aria-label={t("home.sideLabel")}>
          <section className="public-manage-card account-overview-card">
            <p className="public-registration-eyebrow">
              {twoStepOn ? <ShieldCheck size={15} aria-hidden="true" /> : <ShieldAlert size={15} aria-hidden="true" />} {t("home.accountEyebrow")}
            </p>
            <p className="attendee-ov-email" translate="no">{emailWithBreaks(account.verifiedEmail)}</p>
            <p {...reservedHelp(securityNote.lines)}>
              {t("home.cardIntro")}{" "}
              {t(securityKey)}
            </p>
            <Link className={`${authenticatorPrimary ? "primary-button" : "secondary-button"} account-overview-link`} href={needsAuthenticator ? twoStepPathFor("/account") : "/account/profile"}>
              <UserRound size={14} aria-hidden="true" /> {needsAuthenticator ? t("home.setUpAuthenticator") : t("home.profileSecurity")} <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </section>

          <section className="public-manage-card account-overview-card">
            <p className="public-registration-eyebrow"><CircleHelp size={15} aria-hidden="true" /> {t("home.helpEyebrow")}</p>
            <h2>{t("home.helpHeading")}</h2>
            <p {...reservedHelp(helpNote.lines)}>
              {helpSlug ? t("home.help.withEvent") : t("home.help.noEvent")}
            </p>
            <Link
              className="secondary-button account-overview-link"
              href={helpSlug ? `/account/events/${encodeURIComponent(helpSlug)}` : "/recover-registration"}
            >
              {helpSlug ? t("home.getHelp") : t("home.findRegistration")} <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </section>

          {/* Save to the Home Screen (#1713): only for the person's own sign-in; renders nothing where the browser cannot install. */}
          {via === "attendee" && <EnglishContent language={language}><AccountInstallCard /></EnglishContent>}
        </aside>
      </div>
    </PageLanguage>
  );
}

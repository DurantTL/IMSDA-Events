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
import { accountAmountDue, upcomingRegistrations } from "@/modules/attendee-accounts/account-overview";
import { overviewPrimaryCardId } from "@/modules/attendee-accounts/registration-card";
import { listRegistrationsForVerifiedEmail } from "@/modules/attendee-accounts/registrations-repository";
import { acceptOpenInvitesForAccount, listInvitesForAccount } from "@/modules/club-imports/invites";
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
import { ACCOUNT_CARD_INTRO, HELP_NOTES, SECURITY_NOTES } from "./overview-help";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your account",
  robots: { index: false, follow: false, nocache: true },
};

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
    const accepted = await acceptOpenInvitesForAccount({ id: account.id, verifiedEmail: account.verifiedEmail }).catch((error: unknown) => {
      logError("Automatic club invite acceptance failed", error, { accountId: account.id });
      return [];
    });
    // The role just added changes what the sign-in checks and the club list found earlier in this render.
    if (accepted.length > 0) {
      forgetWithinRender("gate-facts:");
      forgetWithinRender("directed-clubs:");
    }
    // A new club role needs two-step sign-in: take them straight to setting it up (the gate sends a signed-in
    // account that still owes the emailed code to that step first, and returns here once done).
    if (accepted.length > 0 && (await accountNeedsSecondStep(account.id, sessionId)) !== "OK") redirect(twoStepPathFor("/account"));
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
    mayHoldRoles ? listInvitesForAccount(account.verifiedEmail) : Promise.resolve([]),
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
  const registrations = registrationsResult.registrations;
  const upcoming = upcomingRegistrations(registrations);
  const amountDue = accountAmountDue(registrations);
  const authenticatorOn = mfaStatus.status === "ACTIVE";
  const hasWorkspaceCards = Boolean(areaCoordinator) || clubs.length > 0 || Boolean(isInstructor);
  // Exactly one filled primary per screen, in this order: an invite's Accept (when one is showing), else the first
  // card with a View registration (any card when none has one), else Find events in the empty states, else (registrations failed to load) a club
  // director's authenticator prompt. The prompt's wording never changes; only its fill does.
  const inviteShowing = invites.length > 0 || areaInvites.length > 0 || instructorInvites.length > 0;
  const needsAuthenticator = !authenticatorOn && clubs.length > 0;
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
  const dueLine = amountDue.totalCents > 0 && (
    <p className="account-overview-alert attendee-ov-due">
      <CircleDollarSign size={16} aria-hidden="true" />{" "}
      {uncardedDue
        ? <span>{dueAmount} still due {amountDue.scope}{onlyPastDue ? " (a past registration)" : ", including past registrations"}. <Link className="empty-state-link" href="/account/registrations">See my registrations</Link></span>
        : <span>{dueAmount} still due {amountDue.scope}</span>}
    </p>
  );
  const helpSlug = upcoming[0]?.event.slug;
  const helpNote = helpSlug ? HELP_NOTES.withEvent : HELP_NOTES.noEvent;
  const securityNote = authenticatorOn ? SECURITY_NOTES.on : clubs.length > 0 ? SECURITY_NOTES.club : SECURITY_NOTES.off;

  return (
    <>
      <AccountPageBanner title={<>Hello, <span translate="no">{account.displayName}</span></>}>
        <p>Here are your event plans and anything you need to finish.</p>
      </AccountPageBanner>

      <Suspense fallback={null}><PayPalReturnNotice /></Suspense>

      {account.youthMatched && (
        <p className="inline-notice">
          Some features are off because this account looks like it belongs to someone under 18 on a club roster. If you are an adult, ask the conference office to check it.
        </p>
      )}

      {invites.length > 0 && <ClubInviteAccept invites={invites} fill="first" />}
      {areaInvites.length > 0 && <AreaCoordinatorInviteAccept invites={areaInvites} fill={invites.length > 0 ? "none" : "first"} />}
      {instructorInvites.length > 0 && <InstructorInviteAccept invites={instructorInvites} fill={invites.length > 0 || areaInvites.length > 0 ? "none" : "first"} />}

      {staffEndedMarker && <StaffSignInEndedNotice marker={staffEndedMarker} />}
      <div className="attendee-ov-layout">
        <div className="attendee-ov-main">
          <section aria-labelledby="attendee-ov-upcoming">
            <PortalSectionHeading eyebrow="Your events" id="attendee-ov-upcoming" title="Coming up for you" />
            {!registrationsResult.ok ? (
              <div className="attendee-ov-notice" role="alert">
                <CircleAlert size={20} aria-hidden="true" />
                <div>
                  <strong>We could not load your registrations</strong>
                  <p>Nothing has been changed. Try again in a moment, or ask the event team if it keeps happening.</p>
                  <a className={`${retryPrimary ? "primary-button" : "secondary-button"} attendee-ov-retry`} href="/account">Try again</a>
                </div>
              </div>
            ) : upcoming.length > 0 ? (
              <>
                {dueLine}
                <ul className="attendee-ov-cards">
                  {upcoming.map((registration) => (
                    <AccountRegistrationCard key={registration.id} registration={registration} primary={cardPrimary && registration.id === primaryCardId} viewFallback />
                  ))}
                </ul>
              </>
            ) : (
              <>
              {dueLine}
              <div className="attendee-ov-empty">
                <Inbox size={22} aria-hidden="true" />
                <div>
                  <h3>{registrations.length === 0 ? "No registrations yet" : "Nothing coming up"}</h3>
                  <p>
                    {registrations.length === 0
                      ? <>Registrations made with <span translate="no">{emailWithBreaks(account.verifiedEmail)}</span> show up here.</>
                      : "Your past and cancelled registrations are still listed under My registrations."}
                  </p>
                  <p className="attendee-ov-empty-links">
                    <Link className={findEventsPrimary ? "primary-button" : "secondary-button"} href="/events">Find events</Link>
                    <Link className="empty-state-link" href="/recover-registration">Find a registration made with another email</Link>
                  </p>
                </div>
              </div>
              </>
            )}
            {registrationsResult.ok && registrations.length > 0 && (
              <p className="attendee-ov-all">
                <Link className="text-button" href="/account/registrations">
                  {registrations.length > upcoming.length && upcoming.length > 0
                    ? `All my registrations (${registrations.length}), including past and cancelled`
                    : "All my registrations"}
                  {" "}<ArrowRight size={14} aria-hidden="true" />
                </Link>
              </p>
            )}
          </section>

          <MyEventStaffing assignments={ownStaffing} />

          {hasWorkspaceCards && (
            <section aria-labelledby="attendee-ov-roles">
              <PortalSectionHeading eyebrow="Your account" id="attendee-ov-roles" title="Your other roles" />
              <div className="attendee-ov-roles">
                {areaCoordinator && (
                  <Suspense fallback={<AreaCoordinatorCardSkeleton />}>
                    <AreaCoordinatorCardSection account={areaCoordinator} />
                  </Suspense>
                )}

                {clubs.length > 0 && (
                  <section className="public-manage-card account-overview-card">
                    <p className="public-registration-eyebrow"><UsersRound size={15} aria-hidden="true" /> {clubs.length === 1 ? "My club" : "My clubs"}</p>
                    <ul className="account-overview-list">
                      {clubs.map((club) => (
                        <li key={club.organizationId}>
                          <Link href={`/account/clubs/${club.organizationId}`}>
                            <strong translate="no">{club.name}</strong>
                            <small>{clubDirectorRoleLabels[club.role]}</small>
                            <ArrowRight size={15} aria-hidden="true" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                    <p className="field-help">Roster, club event registration, and class choices.</p>
                  </section>
                )}

                {isInstructor && (
                  <section className="public-manage-card account-overview-card">
                    <p className="public-registration-eyebrow"><GraduationCap size={15} aria-hidden="true" /> {isInstructor === "tracks" ? "Teaching" : "Honors Weekend"}</p>
                    <h3>Your classes</h3>
                    <p className="field-help">{isInstructor === "tracks" ? "Rosters for the training tracks you teach." : "Class rosters and marking attendance and completion for the classes you teach."}</p>
                    <Link className="secondary-button account-overview-link" href="/account/instructor">
                      Open your classes <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                  </section>
                )}
              </div>
            </section>
          )}
        </div>

        <aside className="attendee-ov-side" aria-label="Account and help">
          <section className="public-manage-card account-overview-card">
            <p className="public-registration-eyebrow">
              {authenticatorOn ? <ShieldCheck size={15} aria-hidden="true" /> : <ShieldAlert size={15} aria-hidden="true" />} Your registration account
            </p>
            <p className="attendee-ov-email" translate="no">{emailWithBreaks(account.verifiedEmail)}</p>
            <p {...reservedHelp(securityNote.lines)}>
              {ACCOUNT_CARD_INTRO}{" "}
              {securityNote.text}
            </p>
            <Link className={`${authenticatorPrimary ? "primary-button" : "secondary-button"} account-overview-link`} href="/account/profile">
              <UserRound size={14} aria-hidden="true" /> {needsAuthenticator ? "Set up an authenticator" : "Profile and security"} <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </section>

          <section className="public-manage-card account-overview-card">
            <p className="public-registration-eyebrow"><CircleHelp size={15} aria-hidden="true" /> Help</p>
            <h2>A question about your event?</h2>
            <p {...reservedHelp(helpNote.lines)}>
              {helpNote.text}
            </p>
            <Link
              className="secondary-button account-overview-link"
              href={helpSlug ? `/account/events/${encodeURIComponent(helpSlug)}` : "/recover-registration"}
            >
              {helpSlug ? "Get event help" : "Find my registration"} <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </section>

          {/* Save to the Home Screen (#1713): only for the person's own sign-in; renders nothing where the browser cannot install. */}
          {via === "attendee" && <AccountInstallCard />}
        </aside>
      </div>
    </>
  );
}

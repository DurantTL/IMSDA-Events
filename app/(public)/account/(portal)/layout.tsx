import { EnglishContent } from "@/components/i18n/page-language";
import { getPageLanguage } from "@/modules/i18n/server";
import { sharedWordsFor } from "@/modules/i18n/ui-words";
import { ShellWords } from "@/components/i18n/shell-words";
import { AccountContent } from "@/components/account-content";
import { PageUseBeacon } from "@/components/page-use-beacon";
import { AccountWorkspaceMenuProvider } from "@/components/account-workspace-menu-context";
import { redirect } from "next/navigation";
import { AccountShellBar } from "@/components/account-shell-bar";
import shellStyles from "@/components/account-shell-bar.module.css";
import { PublicBarHelp } from "@/components/public-bar-help";
import { AccountInstallPromptCapture } from "@/components/account-install-card";
import { AccountAnnouncementBanner } from "@/components/account-announcement-banner";
import { accountPortalNavItems, workspaceMenuNavItems } from "@/components/account-portal-nav";
import { AccountPortalTabsProvider } from "@/components/account-portal-tabs";
import { ActAsBanner } from "@/components/act-as-banner";
import { AttendeeAuthReturn } from "@/components/attendee-sign-in-form";
import { getCurrentSession } from "@/modules/access/current-session";
import { accountSignOutMode, otherWorkspaceContextsForAttendee } from "@/modules/access/workspace-contexts";
import { isStaffSessionTimedOutForLinkedAttendee } from "@/modules/account-merge/staff-timeout";
import { exhibitorNavFlags } from "@/modules/exhibitor-leads/account-repository";
import { hasNetworkingTab } from "@/modules/networking/account-repository";
import { hasClubChatTab } from "@/modules/club-chat/tab";
import { mayEnterClubChatAsTeen } from "@/modules/club-chat/teens";
import { listInvitesForAccount } from "@/modules/club-imports/invites";
import { listAccountBannerAnnouncements } from "@/modules/communications/account-banner";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { signInStepRedirectPath } from "@/modules/attendee-accounts/portal-second-step";
import { HelpReturnTracker } from "@/components/help-return";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { accountNeedsSecondStep, accountNeedsSignInStep } from "@/modules/attendee-accounts/sign-in-gate";
import { TwoStepBanner } from "@/components/two-step-banner";
import { isAreaCoordinator } from "@/modules/organizations/area-coordinators";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import { canViewLeaderDirectory } from "@/modules/leader-directory/domain";
import { isLeaderDirectoryEnabled } from "@/modules/leader-directory/repository";
import { currentStaffActingContext } from "@/modules/organizations/staff-act-as";
import { clubDirectorRoleLabels } from "@/modules/organizations/director-grants-domain";
import { systemRoleText } from "@/modules/access/role-descriptions";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

/**
 * The signed-in attendee area, the account shell: one top bar (`AccountShellBar`, the shared top bar for the family account,
 * the club portal and the Area Coordinator pages), the announcements strip, then each page's navy band and one row of tabs
 * (drawn under the band), with each job (registrations, clubs, profile, sign-in security) on its own page.
 * Every page still checks the session itself; this layout is only chrome,
 * except that it sends a session that owes the sign-in step (#1410) on: the
 * emailed code for a club role without two-step sign-in, or the authenticator
 * or passkey it already has. Club pages ask for a real second step themselves.
 *
 * A staff member "acting as" a club role (#442) reaches this portal with no
 * attendee account at all — the accounts stay separate. Chrome that assumes
 * one (registrations, profile, security, the attendee sign-out button) is
 * left out for them; the banner and "Clubs"/"Area" tabs come from the
 * act-as record instead.
 */
export default async function AccountPortalLayout({ children }: { children: React.ReactNode }) {
  const [{ account, via, sessionId, youthHeld }, staffSession, acting] = await Promise.all([
    getCurrentAttendee(),
    getCurrentSession(),
    currentStaffActingContext(),
  ]);
  if (!account && !acting) {
    if (youthHeld) redirect("/account/youth-waiting");
    redirect(await attendeeSignInRedirectPath());
  }
  // A club role without two-step sign-in enters its emailed code first; one with it confirms it (staff viewing an
  // account use their own). Their own pages open after that; club pages ask for a real second step themselves (#1410).
  const signInStep = account && via === "attendee" ? await accountNeedsSignInStep(account.id, sessionId) : "OK";
  const signInStepPending = signInStep !== "OK";
  // While a staff "act as" is active (#442), act-as pages resolve purely from
  // the staff session: an unrelated attendee cookie on this browser that
  // hasn't finished its sign-in step doesn't send them to /account/two-step.
  // Its account chrome is left out instead, and each page that shows the
  // attendee account checks the sign-in step itself.
  if (signInStep !== "OK" && !acting) redirect(await signInStepRedirectPath(signInStep));
  const chromeAccount = signInStepPending ? null : account;
  // The one other workspace this attendee identity may switch into (#108):
  // the staff workspace, only when this browser also carries a live staff
  // session — the same decision `app-shell.tsx` makes in the other direction.
  // A system administrator's staff session also offers System management (#1009).
  const workspaceContexts = otherWorkspaceContextsForAttendee({
    hasStaffSession: Boolean(staffSession.user),
    isSystemAdmin: staffSession.user?.globalRole === "SYSTEM_ADMIN",
  });
  // (#1947) A person linked to a staff account whose staff sign-in has ended gets a "Staff sign-in" link in the top bar.
  // Never throws; false for attendee-only accounts, staff "act as" sessions and anyone with a live staff session.
  const staffSignInEnded = !staffSession.user && Boolean(account) && via === "attendee" ? await isStaffSessionTimedOutForLinkedAttendee() : false;
  // Banner announcements are account-session only: a staff "act as" with no
  // attendee account (or a second step still pending) gets none. The banner
  // query starts as soon as the clubs load, alongside the coordinator check.
  const clubsPromise = chromeAccount ? listDirectedClubs(chromeAccount.id) : Promise.resolve([]);
  // Someone invited to a club but not in it yet still gets "My club" (opening it accepts the invite).
  const openClubInvitePromise = chromeAccount && via === "attendee"
    ? clubsPromise.then(async (directed) => directed.length === 0 && (await listInvitesForAccount(chromeAccount.verifiedEmail)).length > 0).catch(() => false)
    : Promise.resolve(false);
  const [clubs, areaCoordinator, bannerAnnouncements, leaderDirectorySwitch] = chromeAccount
    ? await Promise.all([
      clubsPromise,
      isAreaCoordinator(chromeAccount.id),
      clubsPromise.then((directed) => listAccountBannerAnnouncements(chromeAccount, directed)),
      isLeaderDirectoryEnabled(),
    ])
    : [[], false, [], false];

  const openClubInvite = await openClubInvitePromise;
  // A club role (or coordinator, or instructor) with no two-step sign-in yet is reminded on every account page (#1410).
  const twoStepNotSetUp = chromeAccount && via === "attendee" && !acting
    ? (await accountNeedsSecondStep(chromeAccount.id, sessionId)) === "SETUP"
    : false;
  // A youth account under 18 has no contact-sharing or networking tabs.
  const social = chromeAccount ? mayUseSocialFeatures(chromeAccount) : false;
  // Exhibitor tabs (#87): only for someone listed on a booth, or who has shared their card. A failed lookup hides them.
  const exhibitorTabs = chromeAccount && social
    ? await exhibitorNavFlags(chromeAccount).catch(() => ({ boothLeads: false, sharedContacts: false }))
    : { boothLeads: false, sharedContacts: false };
  // The Networking tab (#87): a profile to manage or an event that offers it to them. A failed lookup hides it.
  const networking = chromeAccount && social
    ? await hasNetworkingTab(chromeAccount).catch(() => false)
    : false;

  // Club groups: only for someone with something on that page. A failed lookup hides the tab.
  const clubGroups = chromeAccount && via === "attendee" && (social || await mayEnterClubChatAsTeen(chromeAccount))
    ? await hasClubChatTab(chromeAccount.id).catch(() => false)
    : false;

  const items = accountPortalNavItems({
    hasAccount: Boolean(chromeAccount),
    directedClubCount: clubs.length,
    openClubInvite,
    areaCoordinator,
    actingRole: acting?.role ?? null,
    ...exhibitorTabs,
    networking,
    clubGroups,
    leaderDirectory: canViewLeaderDirectory({ enabled: leaderDirectorySwitch, directedRoles: clubs.map((club) => club.role), areaCoordinator }),
  });
  const workspaceMenuItems = workspaceMenuNavItems(items, acting?.role ?? null);

  // The bar follows a translated page's language; the banners stay English and say so (#2057).
  const { language } = await getPageLanguage();

  return (
    <main className="public-registration-page public-manage-page account-portal">
      <AttendeeAuthReturn />
      <HelpReturnTracker />
      {/* Keeps the browser's install prompt if it fires on any account page (#1713). */}
      <AccountInstallPromptCapture />
      <AccountPortalTabsProvider items={items}>
        <AccountWorkspaceMenuProvider items={workspaceMenuItems}>
          <ShellWords words={sharedWordsFor(language)}>
          <AccountShellBar
            identity={acting ? undefined : chromeAccount?.displayName}
            acting={acting ? { role: acting.role ?? null } : null}
            clubRoles={Object.fromEntries(clubs.map((club) => [club.organizationId, clubDirectorRoleLabels[club.role]]))}
            areaRoleLabel={systemRoleText.AREA_COORDINATOR.name}
            clubCount={clubs.length}
            areaCoordinator={areaCoordinator}
            contexts={workspaceContexts}
            staffSignInEnded={staffSignInEnded}
            signOut={accountSignOutMode({ hasAttendeeAccount: Boolean(account), hasStaffSession: Boolean(staffSession.user), actingAsClubRole: Boolean(acting) })}
            help={<PublicBarHelp />}
          />
          </ShellWords>
          <EnglishContent language={language}><ActAsBanner acting={acting} inAccount /></EnglishContent>
          {/* Published event announcements, a thin dismissible strip under the bar on every account page (family, club, coordinator). */}
          {chromeAccount && <EnglishContent language={language}><AccountAnnouncementBanner accountId={chromeAccount.id} announcements={bannerAnnouncements} className={shellStyles.strip} /></EnglishContent>}
          {twoStepNotSetUp && <EnglishContent language={language}><TwoStepBanner clubName={clubs.length === 1 ? clubs[0]!.name : null} hasClubs={clubs.length > 0} /></EnglishContent>}
          <AccountContent>{children}</AccountContent>
          <PageUseBeacon />
        </AccountWorkspaceMenuProvider>
      </AccountPortalTabsProvider>
    </main>
  );
}

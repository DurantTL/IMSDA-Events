import { coordinatorHasSharedForms } from "@/components/club-made-form-shared-nav";
import { AreaClubsSubNav, coordinatorNavItems } from "@/components/area-clubs-subnav";
import { coordinatorShowsWaitlists } from "@/components/coordinator-waitlists-rule";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { accountNeedsSecondStep } from "@/modules/attendee-accounts/sign-in-gate";
import { isAreaCoordinator } from "@/modules/organizations/area-coordinators";
import { accountIsTltDirector } from "@/modules/tlt-directory/access";
import { anyClubUsesMasterGuide } from "@/modules/master-guide/repository";
import { currentStaffActingContext } from "@/modules/organizations/staff-act-as";

/**
 * The coordinator workspace's navy band and task navigation (#1186); the bar above them ("Club coordination", name and role,
 * Help, Sign out) is the account shell's `AccountShellBar`, drawn once by the portal layout. It resolves Waitlists from the same signals the portal
 * layout uses: during a staff act-as, or while this session's second step is
 * pending, none is shown. It is chrome
 * only; every page and route handler under it checks the coordinator grant
 * itself, and nothing here grants or hides authority. `children` (the navy banner)
 * sits above the navigation; `nav` replaces the coordinator's task tabs, as on a viewed club, where the
 * club's own tabs are the one row (#1555). The wrapper class marks the coordinator pages.
 */
export async function CoordinatorShellHeader({ children, nav }: { children?: React.ReactNode; nav?: React.ReactNode } = {}) {
  const [{ account, via, sessionId }, acting] = await Promise.all([getCurrentAttendee(), currentStaffActingContext()]);
  const actingAs = Boolean(acting);
  const secondStepPending = Boolean(account && via === "attendee" && (await accountNeedsSecondStep(account.id, sessionId)) !== "OK");
  const isCoordinator = Boolean(account && via === "attendee" && !actingAs && !secondStepPending && (await isAreaCoordinator(account.id)));
  const showTlt = Boolean(account && isCoordinator && (await accountIsTltDirector(account.id)));
  const showMasterGuide = Boolean(account && isCoordinator && (await anyClubUsesMasterGuide()));
  const showSharedForms = Boolean(account && isCoordinator && (await coordinatorHasSharedForms(account.id)));
  const showWaitlists = coordinatorShowsWaitlists({ account, secondStepPending, actingAs, isCoordinator });
  return (
    <div className="coordinator-shell">
      {children}
      {nav ?? <AreaClubsSubNav items={coordinatorNavItems({ showWaitlists, showTlt, showMasterGuide, showSharedForms, showMessages: isCoordinator })} />}
    </div>
  );
}

"use client";

import { KeyRound, LayoutDashboard, Repeat2, ShieldCheck } from "lucide-react";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AccountWorkspaceMenu } from "@/components/account-workspace-menu";
import { accountShellModel } from "@/components/account-shell-model";
import { AttendeeSignOutButton } from "@/components/attendee-sign-out-button";
import { BrandLink } from "@/components/brand-link";
import { useUi } from "@/components/i18n/shared-words";
import { NavigationLink as Link } from "@/components/navigation-link";
import { STAFF_SIGN_IN_HREF } from "@/components/public-header-links";
import { SharedTopBar } from "@/components/shared-top-bar";
import styles from "@/components/account-shell-bar.module.css";
import type { AccountSignOutMode, WorkspaceContext } from "@/modules/access/workspace-contexts";

/**
 * The account shell's top bar: `SharedTopBar` with the account variant's pieces. One bar for the family account, the club
 * portal and the Area Coordinator pages; the address picks the wording (`accountShellModel`). Left: the logo with
 * "My account", "Club portal" or "Club coordination". Right: the person's name and role as text, **Help**, then (in the
 * Menu panel on a phone) Sign out. The club and coordinator pages also keep their "Your account" drop-down and, for a
 * director of several clubs, Switch club; the family account keeps the staff and system buttons a live staff session may use.
 * Chrome only: the portal layout decides what this session may see and passes it in, and every page checks access itself.
 */
export function AccountShellBar({
  identity,
  acting,
  clubRoles,
  areaRoleLabel,
  clubCount,
  areaCoordinator,
  contexts,
  staffSignInEnded = false,
  signOut,
  help,
}: {
  identity?: string;
  acting: { role: string | null } | null;
  clubRoles: Readonly<Record<string, string>>;
  areaRoleLabel: string;
  clubCount: number;
  /** Whether the person holds the Area Coordinator role (the layout already loads it). */
  areaCoordinator: boolean;
  contexts: WorkspaceContext[];
  staffSignInEnded?: boolean;
  signOut: AccountSignOutMode;
  /** The shared Help button (`PublicBarHelp`: the Forms help popup under the name "Help"). */
  help: ReactNode;
}) {
  const { w } = useUi();
  const model = accountShellModel({ pathname: usePathname(), identity, acting, clubRoles, areaRoleLabel, clubCount, areaCoordinator });
  const who = (className: string): ReactNode => {
    if (model.actingLabel) return <span className={className}>{model.actingLabel}</span>;
    if (!model.name) return null;
    return (
      <span className={className}>
        <span className={styles.name} translate="no">{model.name}</span>
        {model.role && <span className={styles.role}><span aria-hidden="true"> · </span>{model.role}</span>}
      </span>
    );
  };
  return (
    <SharedTopBar
      account={
        <div className={styles.actions}>
          {who(styles.whoPanel)}
          {model.showWorkspaceLinks && staffSignInEnded && (
            <Link className={styles.action} href={STAFF_SIGN_IN_HREF}><KeyRound aria-hidden="true" size={16} />{w("Staff sign-in")}</Link>
          )}
          {model.showWorkspaceLinks && contexts.map((context) => (
            <Link className={styles.action} href={context.href} key={context.kind}>
              {context.kind === "system_admin" ? <ShieldCheck aria-hidden="true" size={16} /> : <LayoutDashboard aria-hidden="true" size={16} />}
              {w(context.label)}
            </Link>
          ))}
          {model.showSwitchClub && <Link className={styles.action} href="/account/clubs"><Repeat2 aria-hidden="true" size={16} />{w("Switch club")}</Link>}
          {model.showWorkspaceMenu && <AccountWorkspaceMenu />}
          {signOut !== "none" && <AttendeeSignOutButton busyLabel={w("Signing out…")} className={styles.action} label={w("Sign out")} endStaffSession={signOut === "both"} />}
        </div>
      }
      brand={
        <BrandLink
          className="public-registration-brand public-event-brand-link"
          labelSuffix={model.labelSuffix}
          section={{ text: w(model.subtitle), productFirst: true, className: styles.section }}
        />
      }
      help={<>{who(styles.whoBar)}{help}</>}
      shell
    />
  );
}

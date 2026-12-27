import type { AccountNavItem } from "@/components/account-section-nav";
import { isClubFormsRole } from "@/modules/club-forms/domain";
import { clubNavLinks } from "@/modules/club-rosters/nav-year-links";
import { CLUB_TOOLS_LABEL, CLUB_TOOLS_PATH, clubToolPaths } from "@/modules/club-features/tools";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export { CLUB_PHONE_BAR_SLOTS, clubPhoneBarSplit, type ClubPhoneBarItem, type ClubPhoneBarKey } from "@/modules/club-rosters/portal-phone-bar";

/**
 * A tab and its pill row (the club menu's two levels). The tab links to its first visible pill, is lit on every pill's
 * page (`isAccountNavItemActive` reads the pills), and keeps `pills` only when two or more are visible: one visible pill
 * is just the tab, with no row. No tab is drawn when no pill is visible.
 */
function tabWithPills(tab: Omit<AccountNavItem, "href" | "pills">, pills: AccountNavItem[]): AccountNavItem[] {
  const first = pills[0];
  if (!first) return [];
  return [{ ...tab, href: first.href, matchChildren: true, ...(pills.length > 1 ? { pills } : { alsoMatchPrefix: first.alsoMatchPrefix }) }];
}

/**
 * The club portal's menu (#644, redesigned to seven tabs): Home, Roster, Events, Records, Orders, Club tools, Club
 * settings. Roster holds the pills Roster, Honors and Class tracking; Records holds Monthly Records, Forms and Health.
 * Every destination keeps the capability check it always had; a tab with no visible page never appears. Home also lists
 * the same pages as a "Jump to" card.
 */
export function clubPortalNavItems({
  base,
  role,
  capabilities,
  clubTools = false,
  teaching = false,
}: {
  base: string;
  role: string;
  capabilities: ClubCapabilities;
  /** The club has an optional feature on that this role can open (#2104). The tab is a link only; each page still checks. */
  clubTools?: boolean;
  /** The signed-in person teaches a class or has a teaching invite waiting (`hasTeachingAssignment`): adds a "Teaching" pill under Events. */
  teaching?: boolean;
}): AccountNavItem[] {
  // Honors, Orders (with supplies on hand) and Class tracking all open on the roster's own gate (#486, #531, #487, #497, #532).
  const roster = capabilities.roster;
  // The honors and class exports live on these two pages (#701); the old reports page redirects to Honors. Their print/export child pages, the roster export and the year-end and month reports keep their parent tab lit (#737).
  const rosterPills: AccountNavItem[] = [
    { href: `${base}/roster`, label: "Roster", matchChildren: true },
    ...(roster ? [{ href: `${base}/honors`, label: "Honors", alsoMatchPrefix: [`${base}/exports/honors`, `${base}/honors/import`, `${base}/honors/archive`] }] : []),
    ...(roster ? [{ href: `${base}/class-tracking`, label: "Class tracking", alsoMatchPrefix: `${base}/exports/class-tracking` }] : []),
  ];
  const recordsPills: AccountNavItem[] = [
    ...(capabilities.submitReports ? [{ href: `${base}/records`, label: "Monthly Records", matchChildren: true, alsoMatchPrefix: `${base}/reports` }] : []),
    // Club forms (#610) hold health and conduct answers, and event health information (#658) is health data: the club's director and deputy only.
    ...(isClubFormsRole(role) ? [{ href: `${base}/forms`, label: "Forms", matchChildren: true }] : []),
    ...(isClubFormsRole(role) ? [{ href: `${base}/health`, label: "Health", matchChildren: true }] : []),
  ];
  return [
    { href: base, label: "Home" },
    ...tabWithPills({ label: "Roster", group: "People", hideGroupLabel: true }, rosterPills),
    // "Teaching" is the person's own classes, not the club's, so it opens the instructor pages outside the club.
    // A pill under Events, so the menu keeps its seven tabs (rule L15).
    ...tabWithPills({ label: "Events", group: "Events", hideGroupLabel: true }, [
      { href: `${base}/events`, label: "Events", matchChildren: true },
      ...(teaching ? [{ href: "/account/instructor", label: "Teaching" }] : []),
    ]),
    ...tabWithPills({ label: "Records", group: "Records", hideGroupLabel: true }, recordsPills),
    // Supplies on hand live inside Orders (#654), so there is no separate Supplies entry.
    ...(roster ? [{ href: `${base}/orders`, label: "Orders", matchChildren: true, group: "Orders", hideGroupLabel: true }] : []),
    // One tab for every turned-on optional feature (#2104), so a feature never needs a tab of its own.
    // Each feature's own page (certificates, letters, ledger and so on) keeps this tab lit, since that is where its tile leads.
    ...(clubTools ? [{ href: `${base}/${CLUB_TOOLS_PATH}`, label: CLUB_TOOLS_LABEL, matchChildren: true, alsoMatchPrefix: Object.values(clubToolPaths).map((path) => `${base}/${path}`), group: "Club", hideGroupLabel: true }] : []),
    ...(capabilities.manageTeam || capabilities.editProfile
      ? [{ href: `${base}/club-info`, label: "Club settings", group: "Club", hideGroupLabel: true }]
      : []),
  ];
}

/** Every page a menu lists, each href once: a tab with pills is replaced by its pills (its link is the first pill's), so each page keeps its own name. The search and the reachability test read this. */
export function flattenNavItems(items: readonly AccountNavItem[]): AccountNavItem[] {
  const seen = new Set<string>();
  return items.flatMap((item) => item.pills ?? [item]).filter((item) => !seen.has(item.href) && seen.add(item.href));
}

/** The pages of the club's Home "Jump to" card: Roster, Honors, Class tracking, Monthly Records, Forms, Health and Teaching, each only when the menu has it. */
export const CLUB_JUMP_LABELS = ["Roster", "Honors", "Class tracking", "Monthly Records", "Forms", "Health", "Teaching"] as const;
export function clubJumpLinks(items: readonly AccountNavItem[], base = "", years: string[] = []): { href: string; label: string }[] {
  const pages = flattenNavItems(items);
  // A read-only `?year=` rides on the Roster link like the tab strip's (clubNavLinks); every other link stays as given.
  const hrefOf = new Map(clubNavLinks(pages, base, years).map(({ item, href }) => [item, href]));
  return CLUB_JUMP_LABELS.flatMap((label) => {
    const page = pages.find((item) => item.label === label);
    return page ? [{ href: hrefOf.get(page) ?? page.href, label }] : [];
  });
}

const SHELL_ORDER = ["Home", "Roster", "Events", "Records", "Monthly Records", "Orders", "Club tools", "Club settings"];

/**
 * The club shell's navigation (#1319): every tab the role already has,
 * as one list: a flat tab row on a wide screen, a menu line and menu when it does not fit, and a phone bar with a More sheet (#1641). This only reorders the
 * items `clubPortalNavItems` or `clubReporterNavItems` already produced, so a
 * role never gains a destination here (no second permission list), and nothing
 * is silently dropped: labels not listed above land at the end, in their
 * original order. Showing or hiding a link is not authorization; each page
 * still checks on the server.
 */
export function clubShellNavigation(items: AccountNavItem[]): AccountNavItem[] {
  const rank = (label: string) => {
    const index = SHELL_ORDER.indexOf(label);
    return index < 0 ? SHELL_ORDER.length : index;
  };
  return items
    .map((item, position) => ({ item, position }))
    .sort((a, b) => rank(a.item.label) - rank(b.item.label) || a.position - b.position)
    .map(({ item }) => item);
}

/** A reporter with no roster access (#375, #377): Home and the two report screens only. */
export function clubReporterNavItems({ base, capabilities }: { base: string; capabilities: ClubCapabilities }): AccountNavItem[] {
  return [
    { href: base, label: "Home" },
    ...(capabilities.submitReports ? [{ href: `${base}/records`, label: "Monthly Records", matchChildren: true, alsoMatchPrefix: `${base}/reports`, group: "Records", hideGroupLabel: true }] : []),
  ];
}

/**
 * The Area Coordinator's view of one club (#722): the club portal's menu in
 * its view-only form. It lists only destinations a coordinator can already
 * open (each page still checks access on the server); the director's
 * editing-only screens (Class tracking, Club settings, Health, Monthly Records
 * entry) and Orders (#918) are never listed. Every item stays inside this club: Roster, Events
 * and Monthly Records are sections of the club's Home page (ages only), and
 * the Sterling Volunteers status, counts and note are on its roster.
 *
 * Anchor items (`#open-club-...`) can't show an active state: the nav reads
 * `usePathname`, which has no hash. Monthly Records is active on the report
 * month pages through `alsoMatchPrefix`.
 */
export function areaClubPortalNavItems({ organizationId }: { organizationId: string }): AccountNavItem[] {
  const base = `/account/area/${encodeURIComponent(organizationId)}`;
  return [
    // Home stays lit on the roster charts page, which its "Roster charts" link opens (#1704).
    { href: base, label: "Home", alsoMatchPrefix: `${base}/charts` },
    { href: `${base}#open-club-roster`, label: "Roster", group: "People", hideGroupLabel: true },
    { href: `${base}/honors`, label: "Honors", group: "People", hideGroupLabel: true },
    { href: `${base}#open-club-events`, label: "Events", group: "Events", hideGroupLabel: true },
    { href: `${base}/forms`, label: "Club forms", matchChildren: true, group: "Events", hideGroupLabel: true },
    { href: `${base}#open-club-reports`, label: "Monthly Records", alsoMatchPrefix: `${base}/reports`, group: "Records", hideGroupLabel: true },
    // No Orders entry (#918): club Orders are not an Area Coordinator's to see, and the server refuses them.
    // Grouped with Records, never under a group named "Orders" (#1187): the menu names no director tool, not even as a hidden heading.
    { href: `${base}/awards`, label: "Earned awards", group: "Records", hideGroupLabel: true },
  ];
}

/**
 * The one tab row of a club an Area Coordinator is viewing (#1555), like the club home's: the club's own view-only tabs.
 * There is no "All clubs" tab in this row; the page's "All clubs" back link and Switch club control (#1759) go to the
 * Clubs list and the other clubs. Each page below still checks access on the server.
 */
export function areaViewedClubNavItems({ organizationId }: { organizationId: string }): AccountNavItem[] {
  return areaClubPortalNavItems({ organizationId });
}

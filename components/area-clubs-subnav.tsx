import type { AccountNavItem } from "@/components/account-section-nav";
import { ClubPortalNav } from "@/components/club-portal-nav";

/**
 * The coordinator's task navigation (#1186): Overview first, then every
 * destination the Clubs menu (#657) always had, with the same routes. There is
 * no "All clubs" tab (#1551): Overview's Clubs at a glance is the one club list
 * and stays lit for the coordinator's club pages (`/account/area/...`).
 * Waitlists is added only for a real Area Coordinator (#599), never for a staff
 * act-as; the page itself still checks on the server, so a link only mirrors that. TLT directory (#1686) is the same
 * kind of link, for the TLT director only. Email drafts (#2248) is for a real coordinator only, like Waitlists.
 */
export function coordinatorNavItems({ showWaitlists = false, showTlt = false, showMasterGuide = false, showSharedForms = false, showMessages = false }: { showWaitlists?: boolean; showTlt?: boolean; showMasterGuide?: boolean; showSharedForms?: boolean; showMessages?: boolean } = {}): AccountNavItem[] {
  return [
    { href: "/account/area-clubs/overview", label: "Overview" },
    // The club list owns the view-only club pages, so Clubs stays lit on them (#1759).
    { href: "/account/area-clubs/clubs", label: "Clubs", alsoMatchPrefix: "/account/area/" },
    { href: "/account/area-clubs/reports", label: "Monthly Records", alsoMatchPrefix: "/account/area-clubs/reports/" },
    { href: "/account/area-clubs/points", label: "Points" },
    { href: "/account/area-clubs/events", label: "Club events" },
    { href: "/account/area-clubs/team-permissions", label: "Team approvals" },
    { href: "/account/area-clubs/applications", label: "New clubs" },
    // Email drafts (#2248): only for a real Area Coordinator, never a staff act-as (staff use the message builder); the pages and routes check on the server.
    ...(showMessages ? [{ href: "/account/area-clubs/messages", label: "Email drafts", alsoMatchPrefix: "/account/area-clubs/messages/" }] : []),
    ...(showWaitlists ? [{ href: "/account/waitlists", label: "Waitlists" }] : []),
    // The TLT directory (#1686): only the Area Coordinator the TLT director setting is on for; the pages and routes check on the server.
    ...(showTlt ? [{ href: "/account/area-clubs/tlt", label: "TLT directory", alsoMatchPrefix: "/account/area-clubs/tlt/" }] : []),
    // Master Guide approvals (#1698): for a real Area Coordinator, once any club uses the optional feature; the page checks on the server.
    ...(showMasterGuide ? [{ href: "/account/area-clubs/master-guide", label: "Master Guide approvals" }] : []),
    // Shared with you (#2099): only for a coordinator a club has given access to a club-made form; the pages check the grant on the server.
    ...(showSharedForms ? [{ href: "/account/area-clubs/shared-forms", label: "Shared with you", alsoMatchPrefix: "/account/area-clubs/shared-forms/" }] : []),
  ];
}

export const areaClubsNavItems: AccountNavItem[] = coordinatorNavItems();

/**
 * The Area Coordinator's task tabs (#657, #1555): the club portal's own tab strip (`ClubPortalNav`), so both portals
 * look the same: a full-width white row, left-aligned, a purple underline on the current tab. When the row does not fit
 * (below 1024px, or too many tabs) it becomes the menu line with a "Coordinator menu" button (#1641); it never scrolls
 * sideways. Active matching (`alsoMatchPrefix`) is the shared one.
 */
export function AreaClubsSubNav({ items = areaClubsNavItems }: { items?: AccountNavItem[] }) {
  return <ClubPortalNav items={items} label="Club coordination" menuLabel="Coordinator menu" />;
}

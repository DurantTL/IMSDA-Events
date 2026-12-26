import type { LucideIcon } from "lucide-react";
import {
  Vote,
  Ticket,
  ClipboardCheck,
  ArrowRightLeft,
  Award,
  CheckCircle2,
  ChartNoAxesCombined,
  FileText,
  FileUp,
  BedDouble,
  CalendarDays,
  Star,
  UtensilsCrossed,
  HeartPulse,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Mail,
  Megaphone,
  Images,
  MessagesSquare,
  Package,
  MoreHorizontal,
  PanelsTopLeft,
  ClipboardPen,
  Settings2,
  Siren,
  ShieldCheck,
  ShoppingBag,
  Store,
  Tag,
  Tags,
  Tent,
  GraduationCap,
  TicketPercent,
  ToggleRight,
  Trophy,
  UserCog,
  Users,
  UsersRound,
  WalletCards,
  HeartHandshake,
  Printer,
  Wrench,
  CreditCard,
  Download,
  Handshake,
  Video,
} from "lucide-react";
import { kitchenCountsPath, type EventPermission } from "@/modules/access/permissions";
import { canManageClubAssignments } from "@/modules/club-registrations/assignments-access";
import { canAccessOperationalHealth, operationalHealthEntryPermissions } from "@/modules/operations/access";
import { canManageProgramAssignments } from "@/modules/program-assignments/access";
import { clubsAdminRecordsHref, isSystemWorkspacePath, systemSubpageTitle } from "@/components/system-navigation";

export { clubsAdminRecordsHref };

/**
 * The single source of the destinations a signed-in staff member may reach:
 * the desktop sidebar (`components/app-shell.tsx`), the phone bottom tabs,
 * and the phone "More" directory (`app/(workspace)/more/page.tsx`) all read
 * this list, so which pages a role can open can't drift between desktop and
 * phone (#475).
 *
 * The sidebar (#964) is short and grouped. System management and the event
 * picker sit above it, then the daily items (Event home, Check-in, Registrations,
 * Payments, Emails) always visible, then the collapsible "Set up" and "Reports"
 * groups, then More last (the one item with no section). A group with no
 * visible item is left out. System management is not a nav item: the shell draws
 * it once above the picker. Attendee list, Imports, Team and Promo codes are not
 * sidebar items: More cards (and their parent pages) reach them. Club features
 * (the club directory, This event's clubs) are More launcher cards too (#741
 * slice 1).
 */
export type SidebarSection = "daily" | "setup" | "reports";

/** The sidebar's sections, in the fixed order they render (#964). */
export const sidebarSectionOrder: readonly SidebarSection[] = ["daily", "setup", "reports"];

/** `null` for the daily items: no heading, never collapsible. */
export const sidebarSectionLabels: Record<SidebarSection, string | null> = {
  daily: null,
  setup: "Set up",
  reports: "Reports",
};

/** The sections whose heading is a button that collapses and expands them (#964). */
export const collapsibleSidebarSections: readonly SidebarSection[] = ["setup", "reports"];

export type NavigationItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  requiredPermission?: EventPermission;
  requiredAnyPermissions?: readonly EventPermission[];
  /** Hidden from a viewer who holds this permission (the kitchen counts item is for staff who do not have the event view, #1029). */
  hiddenWithPermission?: EventPermission;
  /** Hidden from a viewer who holds `has` but lacks `lacks` (kitchen staff without the event view have no dashboard, #1029). */
  hiddenWhenHoldingWithout?: { has: EventPermission; lacks: EventPermission };
  /** The sidebar section the item is listed in; an item without one is not a sidebar item (#964). */
  sidebar?: SidebarSection;
  /**
   * For a page that is not a sidebar item: the sidebar item to highlight while
   * the page is open (#964), so Attendees lights Registrations.
   */
  sidebarParent?: string;
};

/**
 * Adds the current event to a staff link so moving between areas (dashboard,
 * System management, Clubs and churches) keeps it (#616). Replaces any
 * `event` already on the href; leaves the href alone with no event.
 */
export function withCurrentEvent(href: string, eventId: string | null | undefined): string {
  if (!eventId) return href;
  const [pathAndQuery, hash] = href.split("#");
  const [path, query = ""] = pathAndQuery.split("?");
  const params = new URLSearchParams(query);
  params.set("event", eventId);
  return `${path}?${params.toString()}${hash ? `#${hash}` : ""}`;
}

/**
 * One name per staff destination (#685). The nav label, the workspace header
 * title, the page's own title and its `<title>` all read the name defined here,
 * so a section can't be "People" in one place and "Registrations" in another.
 * `staffSubpageTitle` also names the `/more/*` pages that aren't nav items,
 * which the header used to call "More".
 */
export const staffPageTitles = {
  overview: "Event home",
  checkIn: "Check-in",
  registrationForm: "Registration forms",
  attendeeSetup: "Attendee setup",
  tags: "Tags",
  eventSettings: "Event settings",
  registrations: "Registrations",
  attendeeList: "Attendees",
  kitchenReport: "Kitchen report",
  kitchenCounts: "Kitchen counts",
  scannerResults: "Scanner results",
  mealCloseout: "Meal closeout",
  imports: "Imports",
  team: "Team",
  payments: "Payments",
  promoCodes: "Promo codes",
  emails: "Emails",
  more: "More",
  eventSetup: "Event setup",
  eventFeatures: "Event features",
  systemManagement: "System management",
  honorsRosters: "Honors Weekend rosters",
  honorsInstructors: "Instructors",
  honors: "Honors Weekend classes",
  honorsSchedule: "Honors Weekend schedule board",
  clubPacket: "Club packet",
  checkInBook: "Check-in book",
  clubReports: "Club event reports",
  groupedPackets: "Grouped event packets",
  operationalReports: "Operational reports",
  printouts: "Printouts",
  clubMonthlyReport: "Club Monthly Record",
  clubMonthlyReports: "Review monthly records",
  clubs: "Clubs",
  club: "Club",
  clubForm: "Club form",
  clubForms: "Club forms",
  formResponses: "Form responses",
  eventHealth: "Event health information",
  clubAssignments: "Club assignments",
  clubTeachers: "Club teachers",
  eventScoring: "Camporee scoring",
  inspections: "Inspections",
  attendancePoints: "Attendance points",
  eventDebrief: "Event debrief",
  eventBudget: "Budget sheet",
  baptismFollowUp: "Baptism follow-up",
  recognitions: "Recognitions",
  walletPasses: "Wallet passes",
  dayPasses: "Day passes",
  exhibitors: "Exhibitors",
  networking: "Networking",
  constituencySession: "Constituency session",
  onlineSessions: "Online sessions",
  constituencyCheckIn: "Delegate check-in",
  constituencyQuorum: "Quorum dashboard",
  constituencyChurches: "Church setup",
  constituencySubmissions: "Church submissions",
  constituencyBadges: "Delegate badges",
  eventStaffing: "Event staffing",
  teamResults: "Team results",
  teamForm: "Team form",
  eventContent: "Public content",
  eventPatches: "Event patches",
  emergencyPlan: "Emergency plan",
  operationalHealth: "Operational health",
  merchandise: "Merchandise",
  campStore: "Camp store",
  attendeeGroups: "Attendee groups",
  sessionSchedule: "Session schedule",
  assignmentRoster: "Assignment roster",
  programAssignments: "Seminar assignments",
  lodging: "Lodging",
  meals: "Meals",
  lodgingRequests: "Lodging requests",
  lodgingAssignments: "Lodging assignments",
  lodgingMap: "Lodging map",
  issuedAssets: "Issued assets",
  scheduledEmails: "Scheduled emails",
  ledgerCheck: "Ledger check",
  // The money pages the More money tools view lists (#1575): the titles the pages already carry, named once here.
  moreMoneyTools: "More money tools",
  invoices: "Invoices",
  churchOwed: "Owed by churches",
  billingResponsibility: "Billing responsibility",
  scholarshipFund: "Scholarship fund",
  squarePayments: "Unmatched Square payments",
  eventMoneyReport: "Event money report",
  moneyAcrossEvents: "Money across events",
  eventCloseout: "Event closeout",
  attendanceReconciliation: "Attendance reconciliation",
  cancellationPolicy: "Cancellation rules",
  cancellationRequests: "Cancellation requests",
  // The Registrations tab's grouped page of review queues (#1574).
  reviewQueues: "Review queues",
} as const;

/** Help & learning (#1077): not a nav item (the sidebar draws its own link), so it is not in `staffPageTitles`. */
export const helpPageTitle = "Help & learning";
/** The header button for Help & learning reads "Help", like the club and area portal headers. */
export const helpHeaderLabel = "Help";

type SubpageRule = readonly [path: string, match: "exact" | "prefix" | "under", title: string];

/**
 * Checked in order, so a longer or more specific path comes before the path it
 * sits under. `exact` is that path alone, `under` is anything below it, and
 * `prefix` is both.
 */
const subpageRules: readonly SubpageRule[] = [
  // Home (#1568): Needs you and Coming up are the two tabs of one area, so the header names the area.
  // Shared with you (#2099): club-made forms a club shared with this staff member.
  ["/home/shared-forms", "prefix", "Shared with you"],
  ["/home", "prefix", "Home"],
  // Help & learning (#1077) is not a nav item; the sidebar draws its own link.
  // Search (#2109): the full results page behind the header search.
  ["/search", "prefix", "Search"],
  ["/help/glossary", "prefix", "Glossary"],
  ["/help", "prefix", helpPageTitle],
  // Attendee community (#1596): a Communications tab, so the header names it rather than falling back to Event home.
  ["/community", "prefix", "Attendee community"],
  ["/more/honors/rosters", "prefix", staffPageTitles.honorsRosters],
  ["/more/honors/schedule", "prefix", staffPageTitles.honorsSchedule],
  ["/more/honors/instructors", "prefix", staffPageTitles.honorsInstructors],
  ["/more/honors", "prefix", staffPageTitles.honors],
  ["/more/reports/clubs/team-form", "prefix", staffPageTitles.teamForm],
  ["/more/reports/clubs/packet", "prefix", staffPageTitles.clubPacket],
  ["/more/reports/clubs/check-in-book", "prefix", staffPageTitles.checkInBook],
  ["/more/reports/clubs", "prefix", staffPageTitles.clubReports],
  ["/more/reports/packets", "prefix", staffPageTitles.groupedPackets],
  ["/more/reports/printouts", "prefix", staffPageTitles.printouts],
  ["/more/reports", "prefix", staffPageTitles.operationalReports],
  ["/more/features", "prefix", staffPageTitles.eventFeatures],
  ["/more", "exact", staffPageTitles.eventSetup],
  ["/more/clubs/reports/", "under", staffPageTitles.clubMonthlyReport],
  ["/more/clubs/reports", "exact", staffPageTitles.clubMonthlyReports],
  ["/more/clubs", "exact", staffPageTitles.clubs],
  ["/more/clubs/", "under", staffPageTitles.club],
  ["/more/club-forms/", "under", staffPageTitles.clubForm],
  ["/more/club-forms", "exact", staffPageTitles.clubForms],
  ["/information-forms/responses", "prefix", staffPageTitles.formResponses],
  ["/more/club-assignments", "prefix", staffPageTitles.clubAssignments],
  ["/more/club-teachers", "prefix", staffPageTitles.clubTeachers],
  ["/more/event-scoring", "prefix", staffPageTitles.eventScoring],
  ["/more/inspections", "prefix", staffPageTitles.inspections],
  ["/more/attendance-points", "prefix", staffPageTitles.attendancePoints],
  ["/more/debrief", "prefix", staffPageTitles.eventDebrief],
  ["/more/budget", "prefix", staffPageTitles.eventBudget],
  ["/more/baptism-follow-up", "prefix", staffPageTitles.baptismFollowUp],
  ["/more/event-staffing", "prefix", staffPageTitles.eventStaffing],
  ["/more/recognitions", "prefix", staffPageTitles.recognitions],
  ["/more/wallet-passes", "prefix", staffPageTitles.walletPasses],
  ["/more/day-passes", "prefix", staffPageTitles.dayPasses],
  ["/more/exhibitors", "prefix", staffPageTitles.exhibitors],
  ["/more/networking", "prefix", staffPageTitles.networking],
  ["/more/online-sessions", "prefix", staffPageTitles.onlineSessions],
  ["/more/constituency-session/check-in", "exact", staffPageTitles.constituencyCheckIn],
  ["/more/constituency-session/quorum", "exact", staffPageTitles.constituencyQuorum],
  ["/more/constituency-session/churches", "exact", staffPageTitles.constituencyChurches],
  ["/more/constituency-session/submissions", "exact", staffPageTitles.constituencySubmissions],
  ["/more/constituency-session/badges", "exact", staffPageTitles.constituencyBadges],
  ["/more/constituency-session", "prefix", staffPageTitles.constituencySession],
  ["/more/team-results", "prefix", staffPageTitles.teamResults],
  ["/more/event-health", "prefix", staffPageTitles.eventHealth],
  ["/more/event-content", "prefix", staffPageTitles.eventContent],
  ["/more/event-patches", "prefix", staffPageTitles.eventPatches],
  ["/more/emergency-plan", "prefix", staffPageTitles.emergencyPlan],
  // A member's health record (#1584): the title never carries the person's name.
  ["/more/health-records/", "under", "Health record"],
  ["/more/health", "prefix", staffPageTitles.operationalHealth],
  ["/more/ledger-health", "prefix", staffPageTitles.ledgerCheck],
  ["/finance/tools", "prefix", staffPageTitles.moreMoneyTools],
  ["/people/review-queues", "prefix", staffPageTitles.reviewQueues],
  // Each money page names itself (#1575), like the Ledger check, instead of the Payments page it used to sit under.
  // The cancellation request queue is the Money tab's Refunds view, so its heading says Refunds.
  ["/finance/invoices", "prefix", staffPageTitles.invoices],
  ["/finance/church-owed", "prefix", staffPageTitles.churchOwed],
  ["/finance/billing-responsibility", "prefix", staffPageTitles.billingResponsibility],
  ["/finance/scholarship-fund", "prefix", staffPageTitles.scholarshipFund],
  ["/finance/square-payments", "prefix", staffPageTitles.squarePayments],
  ["/finance/money-report/events", "prefix", staffPageTitles.moneyAcrossEvents],
  ["/finance/money-report", "prefix", staffPageTitles.eventMoneyReport],
  ["/finance/closeout", "prefix", staffPageTitles.eventCloseout],
  ["/finance/attendance-reconciliation", "prefix", staffPageTitles.attendanceReconciliation],
  ["/finance/cancellation-policy", "prefix", staffPageTitles.cancellationPolicy],
  ["/finance/cancellation-requests", "prefix", "Refunds"],
  ["/more/kitchen-report/counts", "prefix", staffPageTitles.kitchenCounts],
  ["/more/kitchen-report/closeout", "prefix", staffPageTitles.mealCloseout],
  ["/more/kitchen-report/scanner-import", "prefix", staffPageTitles.scannerResults],
  ["/events-admin", "exact", "Event administration"],
  ["/more/kitchen-report", "prefix", staffPageTitles.kitchenReport],
  ["/more/merchandise", "prefix", staffPageTitles.merchandise],
  ["/more/camp-store", "prefix", staffPageTitles.campStore],
  ["/more/attendee-groups", "prefix", staffPageTitles.attendeeGroups],
  ["/more/sessions", "prefix", staffPageTitles.sessionSchedule],
  ["/more/meals", "prefix", staffPageTitles.meals],
  ["/more/lodging/assignments", "prefix", staffPageTitles.lodgingAssignments],
  ["/more/lodging/map", "prefix", staffPageTitles.lodgingMap],
  ["/more/lodging/requests", "prefix", staffPageTitles.lodgingRequests],
  ["/more/lodging", "prefix", staffPageTitles.lodging],
  ["/more/issued-assets", "prefix", staffPageTitles.issuedAssets],
  ["/communications/scheduled", "prefix", staffPageTitles.scheduledEmails],
  // An event's information forms (#1149) sit in the event workspace but are not a nav item: the More launcher reaches them.
  ["/information-forms", "prefix", "Information forms"],
  ["/more/program-assignments/", "under", staffPageTitles.assignmentRoster],
  ["/more/program-assignments", "exact", staffPageTitles.programAssignments],
];

/** The title a staff page shows in the workspace header, or `null` to use its nav label. */
export function staffSubpageTitle(pathname: string): string | null {
  // A /admin page names itself, not "System management" (#981).
  if (isSystemWorkspacePath(pathname)) return systemSubpageTitle(pathname);
  for (const [path, match, title] of subpageRules) {
    const isExact = pathname === path;
    const isUnder = pathname.startsWith(path.endsWith("/") ? path : `${path}/`);
    if (match === "exact" ? isExact : match === "under" ? isUnder : isExact || isUnder) return title;
  }
  return null;
}

export const systemNavigation: NavigationItem = {
  href: "/admin",
  label: staffPageTitles.systemManagement,
  icon: ShieldCheck,
};

/** The health record import (#878) exists only while the Health Record feature is on; the shell drops its link otherwise. */
export const clubsAdminHealthImportHref = "/admin/clubs/health-import";

/** The Events Administrator's dashboard link, first in the Events view's sidebar (#1245). Its label is its page title; the page keeps its own gate. */
export const eventsAdminHomeItem: NavigationItem = { href: "/events-admin", label: "Event administration", icon: LayoutDashboard };

/** The collapsible groups of the Clubs Administrator's sidebar (#1245). */
export type ClubsNavGroupKey = "clubs-clubs" | "clubs-records" | "clubs-events" | "clubs-forms" | "clubs-applications" | "clubs-people";

export type ClubsNavGroup = { key: ClubsNavGroupKey; label: string; items: readonly NavigationItem[] };

/** The one ungrouped Clubs link, above the groups. Its label is its page title. */
export const clubsAdminHomeItem: NavigationItem = { href: "/admin/clubs", label: "Club administration", icon: LayoutDashboard };

/**
 * The Clubs Administrator's sidebar (#1225, grouped in #1245): the club areas only, with the club management pages
 * Caleb opened to the role on 2026-10-26 (#1232): invites, member transfers, club and health record imports, the honor
 * and supply catalogs and Sterling Volunteers. Labels are the pages' own titles. An item with a `#` opens a section of
 * a page that is already another item's, so it never lights. Shown when the Clubs Administrator view of the role
 * switcher is active. It is a view, not a permission: each page and route checks the role itself.
 */
export const clubsAdminGroups: readonly ClubsNavGroup[] = [
  {
    key: "clubs-clubs",
    label: "Clubs",
    items: [
      { href: "/admin/clubs/summary", label: "Club summary", icon: Tent },
      { href: "/admin/clubs/transfers", label: "Club member transfers", icon: ArrowRightLeft },
      { href: "/admin/clubs/awards", label: "Club awards", icon: Award },
      { href: "/admin/clubs/card-payments", label: "Club card payments", icon: CreditCard },
      { href: "/admin/clubs/master-guide", label: "Master Guide investiture", icon: Award },
      { href: "/admin/clubs/message-builder", label: "Message builder", icon: Mail },
      { href: "/admin/analytics/clubs", label: "Club portal usage", icon: ChartNoAxesCombined },
      { href: "/admin/honors", label: "Honor catalog", icon: Award },
      { href: "/admin/club-supplies", label: "Club supply catalog", icon: Package },
      { href: "/admin/club-quizzes", label: "Club quizzes", icon: ListChecks },
      { href: "/admin/club-courses", label: "Training courses", icon: GraduationCap },
      { href: "/admin/clubs/import", label: "Import clubs", icon: FileUp },
      { href: clubsAdminHealthImportHref, label: "Import health records", icon: HeartPulse },
    ],
  },
  {
    key: "clubs-records",
    label: "Records and points",
    items: [
      { href: clubsAdminRecordsHref, label: "Monthly Records", icon: FileText },
      { href: "/admin/clubs/reports/year-end", label: "Club Year-End Reports", icon: Trophy },
      { href: "/admin/clubs/adventurer-reports", label: "Adventurer monthly report", icon: FileText },
      { href: "/admin/clubs/summary?view=points#points", label: "Points", icon: Star },
      { href: "/admin/clubs/records-export", label: "Export Monthly Records and Points", icon: Download },
      { href: "/admin/clubs/roster-export", label: "Export rosters", icon: Download },
    ],
  },
  {
    key: "clubs-events",
    label: "Club events",
    items: [{ href: "/admin/clubs/summary?view=events#club-events", label: "Club events", icon: CalendarDays }],
  },
  {
    key: "clubs-forms",
    label: "Forms",
    items: [{ href: "/admin/club-forms", label: "Club forms", icon: ListChecks }, { href: "/admin/club-forms/public-page", label: "Public club forms page", icon: Megaphone }],
  },
  {
    key: "clubs-applications",
    label: "Applications",
    items: [
      { href: "/admin/clubs/applications", label: "New club applications", icon: ClipboardPen },
    ],
  },
  {
    key: "clubs-people",
    label: "People",
    items: [
      { href: "/admin/clubs/leaders", label: "Club leaders", icon: Users },
      { href: "/admin/people", label: "Staff and access", icon: UsersRound },
    ],
  },
];

/**
 * The Clubs sidebar as a flat list of pages (the phone Clubs bar, which scrolls sideways, and the active-page match):
 * Club administration, then every group's pages. The `#` section links are left out, so each page is listed once.
 */
export const clubsAdminNavigation: readonly NavigationItem[] = [
  clubsAdminHomeItem,
  ...clubsAdminGroups.flatMap((group) => group.items.filter((item) => !item.href.includes("#"))),
];

/** The Clubs pages that read `?year=`; their sidebar links carry the year the viewer picked. */
export const clubsAdminYearPaths: readonly string[] = ["/admin/clubs", "/admin/clubs/summary", "/admin/clubs/reports", "/admin/clubs/reports/year-end", "/admin/analytics/clubs"];

/** A Clubs sidebar href with `?year=` (before any `#`) when the page reads it and a year is chosen. */
export function clubsAdminHrefForYear(href: string, year: string | null): string {
  if (!year) return href;
  const [pathAndQuery, hash] = href.split("#");
  const [path, query] = pathAndQuery.split("?");
  if (!clubsAdminYearPaths.includes(path)) return href;
  const params = new URLSearchParams(query);
  params.set("year", year);
  return `${path}?${params}${hash ? `#${hash}` : ""}`;
}

/**
 * The Clubs sidebar item a page lights: the longest item path that is the page or a parent of it. The dashboard,
 * "/admin/clubs", is the parent of every club page, so it lights only on exactly that path. On the Club summary,
 * `summaryView` ("records", "points" or "events") lights that view's own item, as the section tabs do. The Monthly
 * Records review list and a club's record under it light the Monthly Records item too (#1552).
 */
export function clubsAdminActiveHref(pathname: string, summaryView?: string | null): string | null {
  // The Club summary's Points and Events views have their own sidebar items (#1304); light the one the section tabs light.
  if (pathname === "/admin/clubs/summary") {
    const viewItem = summaryView === "records" || summaryView === "points" || summaryView === "events"
      ? clubsAdminGroups.flatMap((group) => group.items).find((item) => item.href.startsWith(`/admin/clubs/summary?view=${summaryView}#`))
      : null;
    if (viewItem) return viewItem.href;
  }
  if (pathname === "/admin/clubs/reports" || (pathname.startsWith("/admin/clubs/reports/") && !pathname.startsWith("/admin/clubs/reports/year-end"))) return clubsAdminRecordsHref;
  // Club invites became the Invited view of Club leaders (#1589); the old address redirects there, but the sidebar still lights it.
  if (pathname === "/admin/clubs/invites" || pathname.startsWith("/admin/clubs/invites/")) return "/admin/clubs/leaders";
  return clubsAdminNavigation.reduce<string | null>((best, item) => (
    (pathname === item.href || (item.href !== "/admin/clubs" && pathname.startsWith(`${item.href}/`))) && (!best || item.href.length > best.length) ? item.href : best
  ), null);
}

export const navigation: readonly NavigationItem[] = [
  // The dashboard page needs the event view permission; kitchen staff (#1029) hold only the kitchen counts one and see no dashboard item.
  { href: "/overview", label: staffPageTitles.overview, icon: LayoutDashboard, hiddenWhenHoldingWithout: { has: "MANAGE_KITCHEN_COUNTS", lacks: "VIEW_EVENT" }, sidebar: "daily" },
  // Kitchen staff's one page (#1029). Staff who also have the event view reach it from the kitchen report instead.
  { href: kitchenCountsPath, label: staffPageTitles.kitchenCounts, icon: UtensilsCrossed, requiredPermission: "MANAGE_KITCHEN_COUNTS", hiddenWithPermission: "VIEW_EVENT", sidebar: "daily" },
  { href: "/check-in", label: staffPageTitles.checkIn, icon: CheckCircle2, requiredPermission: "MANAGE_CHECK_IN", sidebar: "daily" },
  { href: "/people", label: staffPageTitles.registrations, icon: UsersRound, requiredPermission: "VIEW_SENSITIVE_DATA", sidebar: "daily" },
  { href: "/finance", label: staffPageTitles.payments, icon: WalletCards, requiredPermission: "MANAGE_FINANCE", sidebar: "daily" },
  { href: "/communications", label: staffPageTitles.emails, icon: Megaphone, requiredPermission: "MANAGE_COMMUNICATIONS", sidebar: "daily" },
  { href: "/more/event-settings", label: staffPageTitles.eventSettings, icon: Settings2, requiredPermission: "CONFIGURE_EVENT", sidebar: "setup" },
  { href: "/registration-builder", label: staffPageTitles.registrationForm, icon: PanelsTopLeft, requiredPermission: "MANAGE_FORMS", sidebar: "setup" },
  { href: "/more/attendee-configuration", label: staffPageTitles.attendeeSetup, icon: Tags, requiredPermission: "CONFIGURE_EVENT", sidebar: "setup" },
  { href: "/more/tags", label: staffPageTitles.tags, icon: Tag, requiredPermission: "CONFIGURE_EVENT", sidebar: "setup" },
  { href: "/more/reports", label: staffPageTitles.operationalReports, icon: ChartNoAxesCombined, requiredPermission: "VIEW_REPORTS", sidebar: "reports" },
  { href: "/more/health", label: staffPageTitles.operationalHealth, icon: HeartPulse, requiredAnyPermissions: operationalHealthEntryPermissions, sidebar: "reports" },
  // Not sidebar items (#964): More cards and parent-page links reach them, and the parent lights up while one is open.
  { href: "/people/attendees", label: staffPageTitles.attendeeList, icon: ListChecks, requiredPermission: "VIEW_SENSITIVE_DATA", sidebarParent: "/people" },
  { href: "/imports", label: staffPageTitles.imports, icon: FileUp, requiredPermission: "MANAGE_IMPORTS", sidebarParent: "/people" },
  { href: "/people/review-queues", label: staffPageTitles.reviewQueues, icon: ClipboardCheck, requiredAnyPermissions: ["VIEW_SENSITIVE_DATA", "MANAGE_REGISTRATION"], sidebarParent: "/people" },
  { href: "/staff", label: staffPageTitles.team, icon: UserCog, requiredPermission: "MANAGE_STAFF", sidebarParent: "/more" },
  { href: "/more/promo-codes", label: staffPageTitles.promoCodes, icon: TicketPercent, requiredPermission: "MANAGE_FINANCE", sidebarParent: "/finance" },
  { href: "/finance/tools", label: staffPageTitles.moreMoneyTools, icon: Wrench, requiredPermission: "MANAGE_FINANCE", sidebarParent: "/finance" },
  { href: "/more/reports/printouts", label: staffPageTitles.printouts, icon: Printer, requiredPermission: "VIEW_REPORTS", sidebarParent: "/more/reports" },
  {
    href: "/more",
    label: staffPageTitles.more,
    icon: MoreHorizontal,
    requiredAnyPermissions: [
      "VIEW_REPORTS",
      "MANAGE_STAFF",
      "MANAGE_FINANCE",
      ...operationalHealthEntryPermissions,
    ],
  },
];

/**
 * The "Event features" page (#965) is a Set up item, shown for CONFIGURE_EVENT. It is
 * a sidebar-only item (not in `navigation`, so it is no phone tab and no More card).
 */
export const eventFeaturesRoute = "/more/features";

export const eventFeaturesItem: NavigationItem = {
  href: eventFeaturesRoute,
  label: "Event features",
  icon: ToggleRight,
  requiredPermission: "CONFIGURE_EVENT",
  sidebar: "setup",
};

/** Whether the page is the Event features page or below it, which lights that item (and not More). */
export function isEventFeaturesPath(pathname: string): boolean {
  return pathname === eventFeaturesRoute || pathname.startsWith(`${eventFeaturesRoute}/`);
}

/**
 * The title the staff shell draws as a page's `h1` (#685, #1772): the profile page, a named sub-page, Event features, or
 * the label of the navigation item the path falls under. A page that draws its own `PageHeader` title is listed in
 * `components/page-header-routes.ts` and the shell skips this.
 */
export function staffShellPageTitle(pathname: string): string {
  if (pathname === "/profile" || pathname.startsWith("/profile/")) return "Your account";
  const subpage = staffSubpageTitle(pathname);
  if (subpage) return subpage;
  if (isEventFeaturesPath(pathname)) return "Event features";
  const current = isSystemWorkspacePath(pathname)
    ? systemNavigation
    // The most specific match wins, so /people/attendees is "Attendees", not "Registrations".
    : navigation.reduce<NavigationItem | null>((best, item) => (
      pathname.startsWith(item.href) && (!best || item.href.length > best.href.length) ? item : best
    ), null) ?? navigation[0];
  return current.label;
}

/** Sidebar-only items that are not in `navigation` (its hrefs are page lookups), placed after the item with this href. */
const sidebarInserts: readonly { after: string; item: NavigationItem }[] = [
  { after: "/more/event-settings", item: eventFeaturesItem },
];

export type SidebarSectionView = {
  section: SidebarSection;
  label: string | null;
  collapsible: boolean;
  items: NavigationItem[];
};

/**
 * The sidebar as sections, each with the items this viewer may see (#964); a
 * section with none is left out. More is not here: it is always last, drawn
 * after the sections (see `orderedSidebarItems`).
 */
export function sidebarSections(selectedPermissions: ReadonlySet<EventPermission>): SidebarSectionView[] {
  return sidebarSectionOrder
    .map((section) => ({
      section,
      label: sidebarSectionLabels[section],
      collapsible: collapsibleSidebarSections.includes(section),
      items: navigation
        .flatMap((item) => [item, ...sidebarInserts.filter((insert) => insert.after === item.href).map((insert) => insert.item)])
        .filter((item) => item.sidebar === section && matchesVisibility(item, selectedPermissions)),
    }))
    .filter((view) => view.items.length > 0);
}

/**
 * The sidebar's visible items in their fixed order, as a flat list: the sections'
 * items, then More last. (The shell draws from `sidebarSections`; the phone tabs
 * read this list.) `showMore` is the launcher rule (`canShowMoreLauncher`), which
 * can admit More when no single permission does.
 */
export function orderedSidebarItems(
  selectedPermissions: ReadonlySet<EventPermission>,
  showMore: boolean,
): NavigationItem[] {
  const more = navigation.filter((item) => item.href === "/more" && showMore);
  // Without the sidebar-only inserts: Event features is a sidebar item only, never a phone tab (#965).
  const inserted = new Set(sidebarInserts.map((insert) => insert.item));
  return [
    ...sidebarSections(selectedPermissions).flatMap((view) => view.items.filter((item) => !inserted.has(item))),
    ...more,
  ];
}

/**
 * The sidebar item a page lights (#964): the page's own item, or for a page that
 * is no sidebar item its parent, or More when the viewer can't see that parent
 * (Imports without Registrations access).
 */
export function sidebarActiveHref(
  current: Pick<NavigationItem, "href" | "sidebarParent">,
  visibleHrefs: ReadonlySet<string>,
): string {
  if (!current.sidebarParent) return current.href;
  return visibleHrefs.has(current.sidebarParent) ? current.sidebarParent : "/more";
}

/**
 * The phone tabs, in `mobileNavigationOrder`, for the items visible to this
 * viewer. "People" is the Registrations page (`/people`): on a phone it is the
 * attendee list staff look people up in, while Team stays a desktop task reached
 * from More. A tab the viewer may not open is dropped, never shown disabled.
 */
export function orderedMobileTabs(visibleItems: readonly NavigationItem[]): NavigationItem[] {
  return mobileNavigationOrder
    .map((href) => visibleItems.find((item) => item.href === href))
    .filter((item): item is NavigationItem => Boolean(item));
}

export function matchesVisibility(
  item: Pick<NavigationItem, "requiredPermission" | "requiredAnyPermissions"> & Pick<NavigationItem, "hiddenWithPermission" | "hiddenWhenHoldingWithout">,
  selectedPermissions: ReadonlySet<EventPermission>,
) {
  if (item.hiddenWithPermission && selectedPermissions.has(item.hiddenWithPermission)) return false;
  const hold = item.hiddenWhenHoldingWithout;
  if (hold && selectedPermissions.has(hold.has) && !selectedPermissions.has(hold.lacks)) return false;
  if (item.requiredPermission && !selectedPermissions.has(item.requiredPermission)) return false;
  if (
    item.requiredAnyPermissions
    && !item.requiredAnyPermissions.some((permission) => selectedPermissions.has(permission))
  ) return false;
  return true;
}

/**
 * A sidebar destination's required permission, looked up by its `href`
 * (without a query string). Lets the phone "More" directory reuse the exact
 * permission the desktop sidebar already requires for the same page,
 * instead of naming it a second time (#475).
 */
export function requiredPermissionFor(href: string): EventPermission | undefined {
  return navigation.find((item) => item.href === href)?.requiredPermission;
}

/**
 * The phone tab bar (#711): five tabs, so each gets an equal, readable share of
 * a 360px screen. Payments (#890) is a sixth tab, drawn only for staff whose
 * `MANAGE_FINANCE` permission makes the item visible, so everyone else still
 * sees five. At check-in a balance or adjustment is a tap away instead of two.
 * Payments therefore has no More card (it would duplicate the tab); Promo codes
 * stay in More, so finance staff still have a More tab.
 */
export const mobileNavigationOrder = [
  "/overview",
  kitchenCountsPath,
  "/people",
  "/check-in",
  "/finance",
  "/communications",
  "/more",
] as const;

/** Staff pages with no sidebar item, opened from a More card (`/community`). */
const moreOnlyPaths = ["/community"] as const;

/**
 * The phone tab to highlight for the sidebar item a page belongs to (#737).
 * Pages the tab bar has no tab for (Settings and its children, the form
 * builder, Tags, Promo codes, Club export/print/year-end pages, ...) are all
 * reached from More, so More stays highlighted instead of no tab. Only existing
 * tabs are used; none is added, renamed or reordered.
 */
export function mobileActiveTabHref(currentHref: string, pathname?: string): string {
  // Pages reached only from a More card, with no sidebar item of their own.
  if (pathname && moreOnlyPaths.some((path) => pathname === path || pathname.startsWith(`${path}/`))) return "/more";
  if ((mobileNavigationOrder as readonly string[]).includes(currentHref)) return currentHref;
  return "/more";
}

/**
 * Short labels for the phone tab bar only (#711). The sidebar keeps the full
 * `label`; a tab not listed here falls back to its full label.
 */
export const mobileNavigationLabels: Readonly<Record<string, string>> = {
  "/overview": "Home",
  [kitchenCountsPath]: "Kitchen",
  "/people": "People",
  "/check-in": "Check-in",
  // Short so six equal tabs fit at 360px; the tab carries aria-label/title "Payments".
  "/finance": "Pay",
  "/communications": "Emails",
  "/more": "More",
};

/**
 * "Clubs and churches" is a club feature, so it shows only when the selected
 * event has a CLUB audience (#481) — that is, when `clubOversight` (from
 * `resolveClubOversight`, true only for a system admin or an EVENT_ADMIN on a
 * CLUB-audience event) is true, exactly as `more/page.tsx` gates it. A GENERAL
 * event never shows it, even for a system admin, who still reaches the
 * churches-and-clubs directory from System management. The href differs by
 * role: system admins get the full directory, event admins the event's club
 * oversight page. Both the sidebar and the phone "More" directory call this
 * so the two destinations can't drift (#475).
 */
export function resolveClubsAndChurchesEntry({
  clubOversight,
  isSystemAdmin,
}: {
  clubOversight: boolean;
  isSystemAdmin: boolean;
}): { href: string; visible: boolean } {
  return {
    href: isSystemAdmin ? "/admin/organizations" : "/more/clubs",
    visible: clubOversight,
  };
}

/**
 * Whether to show the More launcher (the sidebar link and the phone tab). It
 * follows the destinations the user may actually open (#737): the permissions
 * the launcher has always admitted, or any More directory card that is allowed
 * for this user and event. So staff whose only extra grant is
 * `VIEW_HEALTH_INFORMATION` on a club event still find "Event health
 * information". Only visibility: every destination keeps its own server check.
 */
export function canShowMoreLauncher({
  item,
  ...context
}: Omit<MoreDirectoryContext, "eventQuery"> & { item: Pick<NavigationItem, "requiredPermission" | "requiredAnyPermissions"> }): boolean {
  if (matchesVisibility(item, new Set(context.permissions))) return true;
  return buildMoreDirectoryCards({ ...context, eventQuery: "" }).some((card) => card.allowed);
}

/**
 * The phone "More" directory (#475): every staff destination that isn't one
 * of the phone bottom tabs (Payments is one of them for finance staff), grouped the way the mobile review asked for
 * (Event tools, People & clubs, Sales & content, Reports) — a different grouping
 * from the sidebar's, matched to how staff described the tasks they look
 * for on a phone. `buildMoreDirectoryCards` is a pure function of the
 * signed-in user's access, kept in this shared module (rather than inline
 * in `app/(workspace)/more/page.tsx`) so both the page and
 * `tests/mobile-directory-parity.test.ts` can build the same list without
 * duplicating a card's visibility rule. Two cards reuse the sidebar's own
 * required permission via `requiredPermissionFor` instead of naming it a
 * second time. On a CLUB-audience event (#481), "Clubs and churches" shows
 * the directory for system admins and the event's club oversight page for
 * anyone with club oversight (a system admin on a CLUB event sees both); on a
 * GENERAL event neither shows, for any role. The parity test checks
 * both against `resolveClubsAndChurchesEntry` and `/more/clubs`'s own guard.
 */
export type MoreDirectoryGroup = "setup" | "content-sales" | "people-access" | "reports";

export const moreDirectoryGroupOrder: readonly MoreDirectoryGroup[] = [
  "setup",
  "content-sales",
  "people-access",
  "reports",
];

export const moreDirectoryGroupLabels: Record<MoreDirectoryGroup, string> = {
  setup: "Event tools",
  "content-sales": "Sales & content",
  "people-access": "People & clubs",
  reports: "Reports",
};

export type MoreDirectoryCard = {
  key: string;
  group: MoreDirectoryGroup;
  allowed: boolean;
  href: string;
  icon: LucideIcon;
  title: string;
  description: string;
  cta: string;
};

export type MoreDirectoryContext = {
  permissions: readonly EventPermission[];
  /** From `resolveClubOversight` (`modules/club-rosters/event-oversight.ts`), the same call `more/page.tsx` already made. */
  clubOversight: boolean;
  /** Whether the selected event has a CLUB audience (#481), from the same `resolveClubOversight` result. */
  clubEvent: boolean;
  isSystemAdmin: boolean;
  /**
   * Club forms (#610) belong to no event: only system administrators and Event
   * Admins of a current event may open them (`resolveStaffViewer`), so the card
   * follows that rule rather than any event permission.
   */
  clubFormsAccess: boolean;
  /** `?event=<id>` (or `""` when nothing is selected), appended to every event-scoped href. */
  eventQuery: string;
  /**
   * Entry points hidden for this event by the module rules (#741): the Honors
   * Weekend builder and Club forms where neither the module nor the event type
   * calls for them. Relevance only; the routes keep their own authorization.
   */
  hiddenCardKeys?: ReadonlySet<string>;
};

export function buildMoreDirectoryCards({
  permissions,
  clubOversight,
  clubEvent,
  isSystemAdmin,
  clubFormsAccess,
  eventQuery,
  hiddenCardKeys,
}: MoreDirectoryContext): readonly MoreDirectoryCard[] {
  const granted = new Set(permissions);
  const has = (permission: EventPermission) => granted.has(permission);
  const attendeeConfigurationPermission = requiredPermissionFor("/more/attendee-configuration");
  const tagsPermission = requiredPermissionFor("/more/tags");

  const cards: MoreDirectoryCard[] = [
    { key: "event-settings", group: "setup", allowed: has("CONFIGURE_EVENT"), href: `/more/event-settings${eventQuery}`, icon: Settings2, title: "Event settings", description: "Edit dates, location, capacity, registration availability, and publishing.", cta: "Open settings" },
    { key: "attendee-configuration", group: "setup", allowed: Boolean(attendeeConfigurationPermission && has(attendeeConfigurationPermission)), href: `/more/attendee-configuration${eventQuery}`, icon: Tags, title: "Attendee setup", description: "Define the attendee types and per-type pricing this event registers.", cta: "Open attendee setup" },
    { key: "tags", group: "setup", allowed: Boolean(tagsPermission && has(tagsPermission)), href: `/more/tags${eventQuery}`, icon: Tag, title: "Tags", description: "Create and color-code the tags staff use to mark and filter registrations.", cta: "Manage tags" },
    { key: "honors", group: "setup", allowed: has("CONFIGURE_EVENT"), href: `/more/honors${eventQuery}`, icon: Award, title: "Honors Weekend classes", description: "Name this site's sessions and set the honor classes, seats, and age limits it offers.", cta: "Set up classes" },
    { key: "event-sessions", group: "setup", allowed: has("MANAGE_REGISTRATION"), href: `/more/sessions${eventQuery}`, icon: CalendarDays, title: "Session schedule", description: "Set up seminars, workshops and activities with their times, places and leaders, and print the schedule.", cta: "Open the session schedule" },
    { key: "online-sessions", group: "setup", allowed: has("CONFIGURE_EVENT"), href: `/more/online-sessions${eventQuery}`, icon: Video, title: "Online sessions", description: "List the event's online sessions and add their join links for registered attendees.", cta: "Open online sessions" },
    { key: "meals", group: "content-sales", allowed: has("CONFIGURE_EVENT") || has("MANAGE_FINANCE") || has("VIEW_REPORTS"), href: `/more/meals${eventQuery}`, icon: UtensilsCrossed, title: "Meals", description: "Set up meal services, plans and prices, take walk-up orders, and download meal tickets for the café scanner.", cta: "Open meals" },
    { key: "lodging", group: "setup", allowed: has("CONFIGURE_EVENT"), href: `/more/lodging${eventQuery}`, icon: BedDouble, title: "Lodging", description: "See rooms, beds and sites night by night, set capacity, mark units unavailable, and place holds.", cta: "Open lodging" },
    { key: "issued-assets", group: "setup", allowed: has("CONFIGURE_EVENT"), href: `/more/issued-assets${eventQuery}`, icon: KeyRound, title: "Issued assets", description: "Set up keys, keycards, wristbands and welcome packets, add numbered ranges like K-201 to K-260, and see what is in stock.", cta: "Set up assets" },
    { key: "registration-builder", group: "setup", allowed: has("MANAGE_FORMS"), href: `/registration-builder${eventQuery}`, icon: PanelsTopLeft, title: "Registration forms", description: "Build, test, and publish the form people use to register.", cta: "Open form builder" },
    { key: "information-forms", group: "setup", allowed: has("MANAGE_FORMS"), href: `/information-forms${eventQuery}`, icon: ClipboardPen, title: "Information forms", description: "Build surveys and interest forms that gather answers only, with no registration or payment.", cta: "Open information forms" },
    { key: "program-assignments", group: "setup", allowed: canManageProgramAssignments(permissions), href: `/more/program-assignments${eventQuery}`, icon: ListChecks, title: "Seminar assignments", description: "Turn attendee rankings and room limits into reviewed, printable session rosters.", cta: "Preview assignments" },
    { key: "event-content", group: "content-sales", allowed: has("CONFIGURE_EVENT"), href: `/more/event-content${eventQuery}`, icon: FileText, title: "Public content", description: "Speaker bios, seminar descriptions, lodging, schedules, and downloads shown publicly.", cta: "Edit page" },
    { key: "merchandise", group: "content-sales", allowed: has("CONFIGURE_EVENT"), href: `/more/merchandise${eventQuery}`, icon: ShoppingBag, title: "Merchandise", description: "Add products, set artwork and pricing, and control what's available at registration.", cta: "Open merchandise" },
    { key: "camp-store", group: "content-sales", allowed: has("CONFIGURE_EVENT"), href: `/more/camp-store${eventQuery}`, icon: Store, title: "Camp store", description: "List what the camp store sells and keep count of its stock. No sales or money are recorded.", cta: "Open camp store" },
    { key: "promo-codes", group: "content-sales", allowed: has("MANAGE_FINANCE"), href: `/more/promo-codes${eventQuery}`, icon: TicketPercent, title: "Promo codes", description: "Create bounded registration discounts, schedule dates, and review use limits.", cta: "Manage discounts" },
    { key: "community", group: "content-sales", allowed: has("MANAGE_COMMUNICATIONS"), href: `/community${eventQuery}`, icon: MessagesSquare, title: "Attendee community", description: "Open or pause discussion, review attendee reports, and moderate posts and replies.", cta: "Moderate community" },
    { key: "event-photos", group: "content-sales", allowed: has("MANAGE_COMMUNICATIONS"), href: `/community${eventQuery}`, icon: Images, title: "Event photos", description: "Approve photos attendees share and decide takedown requests.", cta: "Review photos" },
    { key: "attendee-groups", group: "people-access", allowed: has("MANAGE_REGISTRATION"), href: `/more/attendee-groups${eventQuery}`, icon: UsersRound, title: "Attendee groups", description: "Put attendees into teams, buses, crews and other groups, and print each group's list.", cta: "Open attendee groups" },
    { key: "staff", group: "people-access", allowed: has("MANAGE_STAFF"), href: `/staff${eventQuery}`, icon: UserCog, title: "Staff", description: "Add staff and choose what each person can do for this event.", cta: "Manage team" },
    // On a CLUB-audience event (#481), system admins reach the
    // churches-and-clubs directory (the sidebar's "Clubs and churches" link
    // for them); on a GENERAL event it stays in System management only...
    {
      key: "clubs-and-churches",
      group: "people-access",
      allowed: isSystemAdmin && clubOversight,
      href: "/admin/organizations",
      icon: UsersRound,
      title: "Clubs and churches",
      description: "The full churches-and-clubs directory: every organization, its directors, and its registrations.",
      cta: "Open directory",
    },
    // ...and anyone with club oversight of this CLUB-audience event — system
    // admins included — keeps the event's own club rosters and monthly
    // reports, gated exactly as on main and by `/more/clubs` itself.
    {
      key: "clubs",
      group: "people-access",
      allowed: clubOversight,
      href: `/more/clubs${eventQuery}`,
      icon: UsersRound,
      title: isSystemAdmin ? "This event's clubs" : "Clubs and churches",
      description: "Every registered club's roster (ages only) and all clubs' Monthly Records, view only.",
      cta: "Open clubs",
    },
    { key: "club-assignments", group: "people-access", allowed: clubEvent && canManageClubAssignments(permissions), href: `/more/club-assignments${eventQuery}`, icon: Tent, title: "Club assignments", description: "Set each registered club's campsite, duty, and activity, then email directors after review.", cta: "Assign clubs" },
    { key: "club-teachers", group: "people-access", allowed: clubEvent && clubOversight, href: `/more/club-teachers${eventQuery}`, icon: GraduationCap, title: "Club teachers", description: "Ask each club who is teaching, count teachers per weekend and club, and warn clubs below the number.", cta: "Open club teachers" },
    { key: "event-scoring", group: "people-access", allowed: clubEvent && (clubOversight || has("MANAGE_REGISTRATION")), href: `/more/event-scoring${eventQuery}`, icon: Trophy, title: "Camporee scoring", description: "Enter scores for each camporee event, rank clubs and Pathfinders, list ribbons for clubs that asked, and publish results to directors.", cta: "Open camporee scoring" },
    { key: "inspection-scoring", group: "people-access", allowed: clubEvent && (clubOversight || has("MANAGE_REGISTRATION")), href: `/more/inspections${eventQuery}`, icon: ClipboardCheck, title: "Inspections", description: "Enter campsite and uniform inspection scores for each club on a phone, or import them from a CSV. The scores go into Camporee scoring.", cta: "Open inspections" },
    { key: "attendance-points", group: "people-access", allowed: clubEvent && clubOversight, href: `/more/attendance-points${eventQuery}`, icon: Trophy, title: "Attendance points", description: "Work out club points for attending this event, review who counted for each club and why, and apply the points to the points board.", cta: "Open attendance points" },
    { key: "debrief", group: "people-access", allowed: clubEvent && (clubOversight || has("MANAGE_FORMS")), href: `/more/debrief${eventQuery}`, icon: ClipboardCheck, title: "Event debrief", description: "Ask the event's staff and the Area Coordinators a few questions the morning after the event, and keep the answers for next year.", cta: "Open event debrief" },
    { key: "baptism-follow-up", group: "people-access", allowed: clubEvent && clubOversight, href: `/more/baptism-follow-up${eventQuery}`, icon: HeartHandshake, title: "Baptism follow-up", description: "Set who is emailed when a club names someone for baptism on its registration, and see which names were passed on.", cta: "Open baptism follow-up" },
    { key: "recognitions", group: "people-access", allowed: clubEvent && has("MANAGE_REGISTRATION"), href: `/more/recognitions${eventQuery}`, icon: Award, title: "Recognitions", description: "Mark who earned a pin, patch or star, undo a mark, and see totals and a hand-out list for each club.", cta: "Open recognitions" },
    { key: "exhibitors", group: "people-access", allowed: has("CONFIGURE_EVENT"), href: `/more/exhibitors${eventQuery}`, icon: Store, title: "Exhibitors", description: "Add exhibitors, print their booth QR codes and see how many people chose to share their contact card.", cta: "Open exhibitors" },
    { key: "networking", group: "people-access", allowed: has("CONFIGURE_EVENT"), href: `/more/networking${eventQuery}`, icon: Handshake, title: "Networking", description: "Set meeting spots, handle reports from attendee networking and see counts.", cta: "Open networking" },
    // The constituency session delegate list (#2047): a system administrator only, on any event where the module is on.
    { key: "constituency-session", group: "people-access", allowed: isSystemAdmin, href: `/more/constituency-session${eventQuery}`, icon: Vote, title: "Constituency session", description: "The delegate list for the conference constituency session: import it, search and filter by church, area and type, and add, edit or remove a delegate.", cta: "Open delegates" },
    { key: "wallet-passes", group: "content-sales", allowed: has("CONFIGURE_EVENT"), href: `/more/wallet-passes${eventQuery}`, icon: WalletCards, title: "Wallet passes", description: "An optional Apple Wallet or Google Wallet button beside each ticket. See whether it is ready for this event.", cta: "Open wallet passes" },
    { key: "day-passes", group: "content-sales", allowed: has("MANAGE_FINANCE"), href: `/more/day-passes${eventQuery}`, icon: Ticket, title: "Day passes", description: "Sell passes for single days without naming each person: set each pass's day, price and quantity, and record payments.", cta: "Open day passes" },
    { key: "event-budget", group: "reports", allowed: clubEvent && (clubOversight || has("MANAGE_FINANCE") || has("VIEW_REPORTS")), href: `/more/budget${eventQuery}`, icon: WalletCards, title: "Budget sheet", description: "A one-page planning budget: income and head counts fill in from registrations, add the costs, and compare with last year.", cta: "Open budget sheet" },
    { key: "event-staffing", group: "people-access", allowed: clubEvent && (clubOversight || has("VIEW_EVENT")), href: `/more/event-staffing${eventQuery}`, icon: UsersRound, title: "Event staffing", description: "List the event's activities, who leads each one, which adults help and how many lifeguards and TLTs each still needs, then print or download it.", cta: "Open event staffing" },
    { key: "event-patches", group: "setup", allowed: clubEvent && has("CONFIGURE_EVENT"), href: `/more/event-patches${eventQuery}`, icon: Trophy, title: "Event patches", description: "Link the patch or pin a club event gives, so directors are suggested it for every member who attended.", cta: "Link patches" },
    { key: "emergency-plans", group: "setup", allowed: has("VIEW_EVENT"), href: `/more/emergency-plan${eventQuery}`, icon: Siren, title: "Emergency plan", description: "Assembly locations, shelters, procedures, and escalation contacts, published in numbered versions and printable for paper.", cta: "Open emergency plan" },
    // Club forms (#610) belong to no event: system administrators, Clubs Administrators and Event Admins of a current event only.
    { key: "club-forms", group: "people-access", allowed: clubFormsAccess, href: `/more/club-forms${eventQuery}`, icon: FileText, title: "Club forms", description: "Membership applications, staff service forms, permission slips, and passenger lists clubs have filled in.", cta: "Open club forms" },
    // Health information for club events (#658): system administrators, plus staff a system administrator gave VIEW_HEALTH_INFORMATION. No role carries it.
    { key: "event-health", group: "people-access", allowed: clubEvent && has("VIEW_HEALTH_INFORMATION"), href: `/more/event-health${eventQuery}`, icon: HeartPulse, title: "Event health information", description: "Dietary notes as entered, the medical-need flag, and emergency contacts for this club event, with a printable confidential sheet.", cta: "Open health information" },
    { key: "lodging-assignments", group: "people-access", allowed: has("MANAGE_REGISTRATION"), href: `/more/lodging/assignments${eventQuery}`, icon: BedDouble, title: "Lodging assignments", description: "Place guests in rooms and sites, move them, run the lodging waitlist, and print rooming lists and occupancy by night.", cta: "Assign lodging" },
    { key: "lodging-requests", group: "people-access", allowed: has("MANAGE_REGISTRATION"), href: `/more/lodging/requests${eventQuery}`, icon: BedDouble, title: "Lodging requests", description: "Review what guests asked for, roommate requests, keep-together rules and the review queue. Nobody is assigned here.", cta: "Review requests" },
    { key: "lodging-map", group: "people-access", allowed: has("MANAGE_REGISTRATION"), href: `/more/lodging/map${eventQuery}`, icon: BedDouble, title: "Lodging map", description: "See the Camp Heritage campus map with each building coloured by how full it is, its rooms and who is placed, and place or move a guest.", cta: "Open lodging map" },
    { key: "attendee-list", group: "people-access", allowed: has("VIEW_SENSITIVE_DATA"), href: `/people/attendees${eventQuery}`, icon: ListChecks, title: "Attendees", description: "One row per attendee with meal, dietary, childcare and volunteer answers, filters, and a CSV download.", cta: "Open attendees" },
    { key: "imports", group: "people-access", allowed: has("MANAGE_IMPORTS"), href: `/imports${eventQuery}`, icon: FileUp, title: "Import registrations", description: "Preview a CSV, review every change, then import approved records.", cta: "Open imports" },
    { key: "reports", group: "reports", allowed: has("VIEW_REPORTS"), href: `/more/reports${eventQuery}`, icon: ChartNoAxesCombined, title: "Operational reports", description: "Print active attendee rosters and review meal, housing, and ranked seminar totals.", cta: "Open reports" },
    { key: "health", group: "reports", allowed: canAccessOperationalHealth(permissions), href: `/more/health${eventQuery}`, icon: HeartPulse, title: "Operational health", description: "Review failed or delayed work, open balances, import exceptions, and capacity warnings.", cta: "Review exceptions" },
  ];
  if (!hiddenCardKeys || hiddenCardKeys.size === 0) return cards;
  return cards.map((card) => (hiddenCardKeys.has(card.key) ? { ...card, allowed: false } : card));
}

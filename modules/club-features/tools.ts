/**
 * The Club tools tab (#2104), pure. The tab lists the optional club features a club has turned on, one tile each, and
 * says which ones this role can open. It never grants access: `clubToolRoleAllows` repeats, per feature, the rule the
 * feature's own page already applies (each rule is that module's own exported check), and the page still checks on the
 * server. A tab or tile is a link, nothing more.
 */

import { canManageClubDocuments } from "@/modules/club-documents/domain";
import { canManageClubCertificates } from "@/modules/club-certificates/domain";
import { canManageClubEquipment } from "@/modules/club-equipment/domain";
import { canManageClubQuizzes } from "@/modules/club-quizzes/domain";
import { canManageClubCourses } from "@/modules/training-courses/domain";
import { canUseClubLedger } from "@/modules/club-ledger/domain";
import { canManageClubLetters } from "@/modules/club-letters/domain";
import { canSendClubMessages } from "@/modules/club-messages/domain";
import { canSeeRosterCharts } from "@/modules/club-roster-charts/domain";
import { canManageClubUnits } from "@/modules/club-units/domain";
import { canManageClubUnitScoring } from "@/modules/club-unit-scoring/domain";
import { CLUB_OPTIONAL_FEATURE_KEYS, canSeeRosterHealth, canSwitchClubFeatures, type ClubOptionalFeatureKey } from "@/modules/club-features/domain";
import { canManageMasterGuide } from "@/modules/master-guide/domain";
import { canManageStaffTraining } from "@/modules/staff-training/domain";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_TOOLS_PATH = "tools";
export const CLUB_TOOLS_LABEL = "Club tools";

/** Where each feature's page lives under the club (relative, no slashes). */
export const clubToolPaths: Record<ClubOptionalFeatureKey, string> = {
  "roster-health-flags": "roster-health",
  "staff-training-records": "staff-training",
  "master-guide-tracking": "master-guide",
  "fill-in-letters": "letters",
  "completion-certificates": "certificates",
  "roster-charts": "charts",
  "club-calendar": "calendar",
  "club-units": "units",
  "club-messages": "messages",
  "card-payments": "card-payments",
  "club-ledger": "ledger",
  // Requirement tracking has no page of its own: it works from a member's in-progress honors on the Honors page.
  "requirement-tracking": "honors",
  "club-equipment": "equipment",
  "club-unit-scoring": "unit-scoring",
  "club-documents": "documents",
  "club-quizzes": "quizzes",
  "club-courses": "courses",
};

/** The word the search box and the tile heading use for a feature's page. */
export const clubToolLabels: Record<ClubOptionalFeatureKey, string> = {
  "roster-health-flags": "Roster health",
  "staff-training-records": "Staff training",
  "master-guide-tracking": "Master Guide tracking",
  "fill-in-letters": "Letters and certificates",
  "completion-certificates": "Class and honor certificates",
  "roster-charts": "Roster charts",
  "club-calendar": "Club calendar",
  "club-units": "Units",
  "club-messages": "Club messages",
  "card-payments": "Card payments",
  "club-ledger": "Club money",
  "requirement-tracking": "Requirement tracking",
  "club-equipment": "Equipment and loans",
  "club-unit-scoring": "Unit scoring",
  "club-documents": "Club documents",
  "club-quizzes": "Quizzes",
  "club-courses": "Volunteer courses",
};

/** The capabilities these rules read: a subset of what a club role has. */
export type ClubToolCapabilities = Pick<ClubCapabilities, "editProfile" | "guardians" | "seeBirthDates" | "roster">;

/**
 * Whether the role can open the feature's page (the feature being on is checked apart). These are the same checks as
 * each page: roster health needs `canSeeRosterHealth`; the calendar is open to any club role that reaches this tab.
 */
export function clubToolRoleAllows(key: ClubOptionalFeatureKey, capabilities: ClubToolCapabilities): boolean {
  switch (key) {
    case "roster-health-flags": return canSeeRosterHealth(capabilities);
    case "staff-training-records": return canManageStaffTraining(capabilities);
    case "master-guide-tracking": return canManageMasterGuide(capabilities);
    case "fill-in-letters": return canManageClubLetters(capabilities);
    case "completion-certificates": return canManageClubCertificates(capabilities);
    case "roster-charts": return canSeeRosterCharts(capabilities);
    // The calendar page is open to every active club role; only changing it needs the director or deputy.
    case "club-calendar": return true;
    case "club-units": return canManageClubUnits(capabilities);
    // Messages draw on the roster's contacts, so the page needs that unlock as well as the sending role.
    case "club-messages": return capabilities.guardians && canSendClubMessages(capabilities);
    // The same check as the Card payments page (loadClubCardPaymentsPage): the roles that can edit the club profile.
    case "card-payments": return capabilities.editProfile;
    case "club-ledger": return canUseClubLedger(capabilities);
    // The same roles as the Honors page and its edit routes: the roster roles (director, deputy, registrar).
    case "requirement-tracking": return capabilities.roster;
    case "club-equipment": return canManageClubEquipment(capabilities);
    case "club-unit-scoring": return canManageClubUnitScoring(capabilities);
    case "club-documents": return canManageClubDocuments(capabilities);
    case "club-quizzes": return canManageClubQuizzes(capabilities);
    case "club-courses": return canManageClubCourses(capabilities);
  }
}

/** The features that are on and that this role can open, in the list's fixed order. */
export function clubToolsOnForRole(enabled: readonly ClubOptionalFeatureKey[], capabilities: ClubToolCapabilities): ClubOptionalFeatureKey[] {
  return CLUB_OPTIONAL_FEATURE_KEYS.filter((key) => enabled.includes(key) && clubToolRoleAllows(key, capabilities));
}

/**
 * The features that are off, shown dimmed to the roles that can switch features (director and deputy) and to nobody
 * else, each linking to its switch in Club settings.
 */
export function clubToolsAvailableToTurnOn(enabled: readonly ClubOptionalFeatureKey[], capabilities: ClubToolCapabilities): ClubOptionalFeatureKey[] {
  if (!canSwitchClubFeatures(capabilities)) return [];
  return CLUB_OPTIONAL_FEATURE_KEYS.filter((key) => !enabled.includes(key));
}

/** The tab shows only when at least one turned-on feature is one this role can open. */
export function clubToolsTabVisible(enabled: readonly ClubOptionalFeatureKey[], capabilities: ClubToolCapabilities): boolean {
  return clubToolsOnForRole(enabled, capabilities).length > 0;
}

/** The pages the club search adds: the Club tools page and each turned-on feature page the role can open. Nothing when the tab is hidden. */
export function clubToolSearchPages(base: string, enabled: readonly ClubOptionalFeatureKey[], capabilities: ClubToolCapabilities): Array<{ href: string; label: string; parent?: string }> {
  const on = clubToolsOnForRole(enabled, capabilities);
  if (on.length === 0) return [];
  return [
    { href: `${base}/${CLUB_TOOLS_PATH}`, label: CLUB_TOOLS_LABEL },
    ...on.map((key) => ({ href: `${base}/${clubToolPaths[key]}`, label: clubToolLabels[key], parent: CLUB_TOOLS_LABEL })),
  ];
}

/** The one-line description a tile shows. */
export const clubToolSummaries: Record<ClubOptionalFeatureKey, string> = {
  "roster-health-flags": "Who on your roster has an old record or is missing something.",
  "staff-training-records": "Certifications, workshops and outside training your adults have completed.",
  "master-guide-tracking": "Master Guide candidates and where each is in the approval chain.",
  "fill-in-letters": "Letter and certificate templates that fill in each name.",
  "completion-certificates": "Print certificates for completed honors and classes.",
  "roster-charts": "Counts of your roster by class, grade and member type.",
  "club-calendar": "Your club's meetings, outings and deadlines.",
  "club-units": "Split the club into units and place members in them.",
  "club-messages": "Email your club's parents or staff, one message a day.",
  "card-payments": "Connect your local church's Square, Stripe or PayPal account for card payments.",
  "club-ledger": "Money in and out, with a running balance.",
  "requirement-tracking": "Tick off an honor's requirements one by one, from the Honors page.",
  "club-equipment": "What the club owns, who has borrowed it and what is overdue.",
  "club-unit-scoring": "Score units at meetings and see unit totals and rankings.",
  "club-documents": "Your club's bylaws, budgets and plans, kept as files.",
  "club-quizzes": "Write multiple-choice quizzes, practice them, and send one-try links with scores.",
  "club-courses": "Give conference training courses to your adults and see who passed.",
};

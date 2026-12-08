/**
 * What the account shell's top bar shows (the account variant of the shared top bar, three headers instead of seven).
 * One bar serves the family account, the club portal and the Area Coordinator pages; the page's address says which.
 * Pure and client-safe: the portal layout decides what the signed-in session may see (identity, acting, sign-out) and
 * passes it in, this only chooses the wording.
 */

export type AccountShellSection = "family" | "club" | "area";

/** Which part of the account the address is in. Static pages beside the id routes (`/account/clubs`, `/account/clubs/choose`, `/account/area/health`) belong to the family account. */
export function accountShellSection(pathname: string): { section: AccountShellSection; organizationId: string | null } {
  const club = /^\/account\/clubs\/([^/]+)/.exec(pathname);
  if (club && club[1] !== "choose") return { section: "club", organizationId: club[1] };
  // The coordinator shell: the Clubs section, a coordinator's view of one club, and Waitlists (#1186, #722, #599).
  const area = /^\/account\/area\/([^/]+)/.exec(pathname);
  if (/^\/account\/(area-clubs|waitlists)(\/|$)/.test(pathname) || (area && area[1] !== "health")) return { section: "area", organizationId: null };
  return { section: "family", organizationId: null };
}

export type AccountShellModel = {
  section: AccountShellSection;
  /** The small line under the logo's name: "My account", "Club portal" or "Club coordination". */
  subtitle: string;
  /** The logo link's accessible name after the product name. */
  labelSuffix: string;
  /** The signed-in person's name; null for a staff "act-as" session and while a second step is pending. */
  name: string | null;
  /** The person's role in this part of the account; null in the family account. */
  role: string | null;
  /** Shown instead of a name while a staff member acts as a club role (#442); only on club and coordinator pages. */
  actingLabel: string | null;
  /** The "Your account" drop-down: club and coordinator pages only (the family account's tab row lists the same places). */
  showWorkspaceMenu: boolean;
  /** "Switch club": a club page for someone with more than one club. */
  showSwitchClub: boolean;
  /** The staff and system buttons: family pages only (#1009). */
  showWorkspaceLinks: boolean;
};

const SUBTITLES: Record<AccountShellSection, { subtitle: string; labelSuffix: string }> = {
  family: { subtitle: "My account", labelSuffix: "My account, calendar" },
  club: { subtitle: "Club portal", labelSuffix: "Club portal, calendar" },
  area: { subtitle: "Club coordination", labelSuffix: "Club coordination, calendar" },
};

export function accountShellModel(input: {
  pathname: string;
  /** The attendee's display name, or null/undefined when there is none to show (staff act-as, second step pending). */
  identity: string | null | undefined;
  /** The staff "act-as" context, if any. */
  acting: { role: string | null } | null;
  /** The person's role label for each club they direct, by organization id. */
  clubRoles: Readonly<Record<string, string>>;
  /** The label for an Area Coordinator ("Area Coordinator"). */
  areaRoleLabel: string;
  clubCount: number;
  /** Whether the person holds the Area Coordinator role. Without it (and not acting as one) a coordinator address falls back to the family bar. */
  areaCoordinator: boolean;
}): AccountShellModel {
  const found = accountShellSection(input.pathname);
  const { organizationId } = found;
  const section: AccountShellSection = found.section === "area" && !input.acting && !input.areaCoordinator ? "family" : found.section;
  const words = SUBTITLES[section];
  const base = { section, ...words, showWorkspaceMenu: section !== "family", showWorkspaceLinks: section === "family" };
  if (input.acting && section !== "family") {
    const actingLabel = section === "club"
      ? "Acting as club director"
      : input.acting.role === "AREA_COORDINATOR" || input.acting.role == null
        ? `Acting as ${input.areaRoleLabel}`
        : input.acting.role === "CLUB_DIRECTOR" ? "Acting as club director" : "Staff act-as";
    return { ...base, name: null, role: null, actingLabel, showSwitchClub: false };
  }
  const name = input.acting ? null : input.identity ?? null;
  return {
    ...base,
    name,
    role: section === "club" ? (organizationId ? input.clubRoles[organizationId] ?? null : null) : section === "area" ? input.areaRoleLabel : null,
    actingLabel: null,
    showSwitchClub: section === "club" && Boolean(name) && input.clubCount > 1,
  };
}

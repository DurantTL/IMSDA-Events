/**
 * Club director grants (#354): the rules, kept pure so every screen and every
 * later club slice (roster, registration, class selection) decides "does this
 * person direct this club right now?" the same way.
 */

import { clubRoleText } from "@/modules/access/role-descriptions";

export const clubDirectorRoleLabels = {
  DIRECTOR: clubRoleText.DIRECTOR.name,
  DEPUTY: clubRoleText.DEPUTY.name,
  REGISTRAR: clubRoleText.REGISTRAR.name,
  REPORTER: clubRoleText.REPORTER.name,
} as const;

export type ClubRole = keyof typeof clubDirectorRoleLabels;

export const clubRoleDescriptions: Record<ClubRole, string> = {
  DIRECTOR: clubRoleText.DIRECTOR.summary,
  DEPUTY: clubRoleText.DEPUTY.summary,
  REGISTRAR: clubRoleText.REGISTRAR.summary,
  REPORTER: clubRoleText.REPORTER.summary,
};

/**
 * What each club role may do (#375). One table so every page and route asks
 * the same question. Full birth dates stay with directors and deputies
 * (ADR 0005 Addendum A); a registrar can type one in but sees ages only.
 */
export type ClubCapabilities = {
  roster: boolean;
  registerForEvents: boolean;
  seeBirthDates: boolean;
  manageTeam: boolean;
  editProfile: boolean;
  submitReports: boolean;
  /** Guardian contacts on the roster (#510): the club's director and deputy only; a registrar never sees them. */
  guardians: boolean;
};

const leader: ClubCapabilities = {
  roster: true, registerForEvents: true, seeBirthDates: true, manageTeam: true, editProfile: true, submitReports: true, guardians: true,
};

const capabilitiesByRole: Record<ClubRole, ClubCapabilities> = {
  DIRECTOR: leader,
  DEPUTY: leader,
  REGISTRAR: {
    roster: true, registerForEvents: true, seeBirthDates: false, manageTeam: false, editProfile: false, submitReports: false, guardians: false,
  },
  REPORTER: {
    roster: false, registerForEvents: false, seeBirthDates: false, manageTeam: false, editProfile: false, submitReports: true, guardians: false,
  },
};

export function clubCapabilities(role: ClubRole): ClubCapabilities {
  return capabilitiesByRole[role];
}

/** Roles a club's own director or deputy may give or take away. Conference staff may give any role. */
export const clubAssignableRoles = ["REGISTRAR", "REPORTER"] as const satisfies readonly ClubRole[];

export function clubRoleIsAssignableByClub(role: ClubRole) {
  return (clubAssignableRoles as readonly ClubRole[]).includes(role);
}

/**
 * The club roles a form offers. `limited` is for someone who may not hand out
 * director, deputy or registrar (#2365); the server checks every save.
 */
export function handOutClubRoles(limited: boolean, roles: readonly ClubRole[] = Object.keys(clubDirectorRoleLabels) as ClubRole[]): ClubRole[] {
  return limited ? roles.filter((role) => role === "REPORTER") : [...roles];
}

export type DirectorGrantStatus = "SCHEDULED" | "ACTIVE" | "ENDED" | "REVOKED";

export const directorGrantStatusLabels: Record<DirectorGrantStatus, string> = {
  SCHEDULED: "Starts later",
  ACTIVE: "Active",
  ENDED: "Ended",
  REVOKED: "Revoked",
};

export type DirectorGrantWindow = {
  effectiveFrom: Date;
  effectiveTo: Date | null;
  revokedAt: Date | null;
};

/** Revocation wins over dates; the window is [effectiveFrom, effectiveTo). */
export function directorGrantStatus(grant: DirectorGrantWindow, now: Date): DirectorGrantStatus {
  if (grant.revokedAt) return "REVOKED";
  if (grant.effectiveFrom > now) return "SCHEDULED";
  if (grant.effectiveTo && grant.effectiveTo <= now) return "ENDED";
  return "ACTIVE";
}

export function directorGrantIsActive(grant: DirectorGrantWindow, now: Date) {
  return directorGrantStatus(grant, now) === "ACTIVE";
}

/**
 * Two unrevoked grants for the same person and club may not overlap: one
 * person, one club, one authority at a time. A missing end is open-ended.
 */
export function directorGrantWindowsOverlap(
  a: Pick<DirectorGrantWindow, "effectiveFrom" | "effectiveTo">,
  b: Pick<DirectorGrantWindow, "effectiveFrom" | "effectiveTo">,
) {
  const aEndsAfterBStarts = a.effectiveTo === null || a.effectiveTo > b.effectiveFrom;
  const bEndsAfterAStarts = b.effectiveTo === null || b.effectiveTo > a.effectiveFrom;
  return aEndsAfterBStarts && bEndsAfterAStarts;
}

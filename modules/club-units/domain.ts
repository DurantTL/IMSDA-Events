/**
 * Optional club units (#1690), pure. A club switches units on in Club settings (feature `club-units`, off by default); the
 * club's director and deputy then name units for the club year, choose a counselor, captain and scribe from the roster and
 * place members. The three roles are roster members shown as plain labels: they are not accounts and give no access.
 */

import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_UNITS_FEATURE_KEY = "club-units" as const;

export const UNIT_NAME_MAX = 60;
export const UNITS_PER_CLUB_MAX = 30;

/** NAD's suggested unit size: about 4 to 8 members. A hint only; nothing is blocked. */
export const UNIT_SIZE_HINT = { min: 4, max: 8 } as const;

export const UNIT_ROLES = ["counselor", "captain", "scribe"] as const;
export type UnitRole = (typeof UNIT_ROLES)[number];
export const unitRoleLabels: Record<UnitRole, string> = { counselor: "Counselor", captain: "Captain", scribe: "Scribe" };

/** Who may manage units: the club's director and deputy, the same people who edit the club profile and roster. */
export function canManageClubUnits(capabilities: Pick<ClubCapabilities, "editProfile">): boolean {
  return capabilities.editProfile;
}

/** The roster's `?unit=` value that lists people placed in no unit. Any other value is a unit id. */
export const ROSTER_NO_UNIT_FILTER = "none";

/** Collapses runs of spaces and trims, so "  Blue   Hawks " and "Blue Hawks" are one name. */
export function normalizeUnitName(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

/** The key two names are compared by: case and accents ignored. */
export function unitNameKey(name: string): string {
  return normalizeUnitName(name).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function unitNameTaken(name: string, others: ReadonlyArray<{ name: string }>): boolean {
  const key = unitNameKey(name);
  return others.some((other) => unitNameKey(other.name) === key);
}

export type UnitSizeHint = { level: "empty" | "small" | "ok" | "large"; text: string };

/** The plain-words size note under a unit: how many members, and how that compares with the suggested 4 to 8. */
export function unitSizeHint(memberCount: number): UnitSizeHint {
  const { min, max } = UNIT_SIZE_HINT;
  const count = `${memberCount} ${memberCount === 1 ? "member" : "members"}`;
  if (memberCount === 0) return { level: "empty", text: `No members yet. NAD suggests about ${min} to ${max} per unit.` };
  if (memberCount < min) return { level: "small", text: `${count}. NAD suggests about ${min} to ${max} per unit.` };
  if (memberCount > max) return { level: "large", text: `${count}. NAD suggests about ${min} to ${max} per unit.` };
  return { level: "ok", text: `${count}. That is within the suggested ${min} to ${max}.` };
}

export type UnitFilterMember = { unitId?: string | null };

/** The roster's unit filter: blank is everyone, `none` is nobody placed, otherwise the one unit. */
export function matchesUnitFilter(member: UnitFilterMember, unit: string | undefined): boolean {
  if (!unit) return true;
  return unit === ROSTER_NO_UNIT_FILTER ? !member.unitId : member.unitId === unit;
}

/** A filter value from the address that names a real unit (or "none"); anything else is no filter. */
export function validUnitFilter(value: string, units: ReadonlyArray<{ id: string }>): string {
  if (value === ROSTER_NO_UNIT_FILTER) return value;
  return units.some((unit) => unit.id === value) ? value : "";
}

export const UNITS_PATH = "units";

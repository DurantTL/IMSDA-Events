/**
 * Optional club equipment (#1699), pure. A club switches equipment on in Club settings (feature `club-equipment`, off by
 * default); the club's director and deputy then keep a list of what the club owns (name, how many, condition, where it is
 * kept), lend an item to a person on the roster with a due date, and take it back with its condition. Nothing here holds
 * a health detail, a contact or a payment, and no photo is stored.
 *
 * Due dates are calendar dates (YYYY-MM-DD), so no time zone arithmetic can move one to another day.
 */

import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_EQUIPMENT_FEATURE_KEY = "club-equipment" as const;
export const CLUB_EQUIPMENT_PATH = "equipment";

export const EQUIPMENT_NAME_MAX = 80;
export const EQUIPMENT_LOCATION_MAX = 120;
export const EQUIPMENT_NOTES_MAX = 500;
export const EQUIPMENT_QUANTITY_MAX = 9999;
export const EQUIPMENT_ITEMS_PER_CLUB_MAX = 500;

export const EQUIPMENT_CONDITIONS = ["NEW", "GOOD", "FAIR", "POOR"] as const;
export type EquipmentCondition = (typeof EQUIPMENT_CONDITIONS)[number];
export const equipmentConditionLabels: Record<EquipmentCondition, string> = { NEW: "New", GOOD: "Good", FAIR: "Fair", POOR: "Poor, needs repair" };

export function isEquipmentCondition(value: unknown): value is EquipmentCondition {
  return typeof value === "string" && (EQUIPMENT_CONDITIONS as readonly string[]).includes(value);
}

/** Who may manage equipment: the club's director and deputy, the same people who edit the club profile and roster. */
export function canManageClubEquipment(capabilities: Pick<ClubCapabilities, "editProfile">): boolean {
  return capabilities.editProfile;
}

/** Collapses runs of spaces and trims. */
export function normalizeEquipmentText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Like `normalizeEquipmentText`, but keeps line breaks (for notes): spaces and tabs collapse, and at most one blank line is left between paragraphs. */
export function normalizeEquipmentNotes(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** How many of an item are out right now, from its open loans. */
export function quantityOut(openLoans: ReadonlyArray<{ quantity: number }>): number {
  return openLoans.reduce((total, loan) => total + loan.quantity, 0);
}

/** How many of an item are on the shelf: the total less what is out (never below zero). */
export function quantityAvailable(total: number, openLoans: ReadonlyArray<{ quantity: number }>): number {
  return Math.max(0, total - quantityOut(openLoans));
}

/** A loan is overdue when it is not back and its due date is before today's calendar date (the due day itself is not late). */
export function isLoanOverdue(loan: { dueDate: string; returnedAt: Date | string | null }, today: string): boolean {
  return !loan.returnedAt && loan.dueDate < today;
}

/** Whole days late, 0 when not overdue. Both are YYYY-MM-DD; noon UTC keeps day arithmetic off the clock changes. */
export function daysOverdue(dueDate: string, today: string): number {
  const ms = new Date(`${today}T12:00:00Z`).getTime() - new Date(`${dueDate}T12:00:00Z`).getTime();
  return ms > 0 ? Math.round(ms / 86_400_000) : 0;
}

export const equipmentPlural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const conditionRank: Record<EquipmentCondition, number> = { NEW: 3, GOOD: 2, FAIR: 1, POOR: 0 };

/**
 * The condition an item is left in after a return: the worse of what it was and what it came back as. A return never
 * improves an item, because the rest of the stock may not have been touched.
 */
export function conditionAfterReturn(current: EquipmentCondition, returned: EquipmentCondition): EquipmentCondition {
  return conditionRank[returned] < conditionRank[current] ? returned : current;
}

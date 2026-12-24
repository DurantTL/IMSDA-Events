import { calendarDateIn } from "@/modules/calendar/domain";
import { ageOn } from "@/modules/club-rosters/domain";

/**
 * Youth accounts: a Pathfinder or TLT aged 13 to 17 has their own account only with a parent's approval. Pure rules, so they can
 * be tested without a database.
 */

export const YOUTH_MIN_AGE = 13;
export const YOUTH_ADULT_AGE = 18;
export const YOUTH_CODE_LIFETIME_DAYS = 7;
export const YOUTH_PARENT_LINK_DAYS = 14;

/** No look-alike characters (0/O, 1/I/L). */
export const YOUTH_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const YOUTH_CODE_LENGTH = 12;

/** Spaces, dashes and letter case in a typed code don't matter. */
export function normalizeYouthCode(typed: string) {
  return typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function formatYouthCode(code: string) {
  return code.match(/.{1,4}/g)?.join("-") ?? code;
}

export type YouthAgeProblem = "NO_BIRTH_DATE" | "UNDER_13" | "ADULT";

export const youthAgeProblemText: Record<YouthAgeProblem, string> = {
  NO_BIRTH_DATE: "Add a birth date to the roster first.",
  UNDER_13: "Accounts start at age 13.",
  ADULT: "18 or older: they can make an ordinary account.",
};

/** Whether a birth date allows a youth account today, and if not, why. */
export function youthAgeProblem(birthDate: string | null, now: Date): YouthAgeProblem | null {
  const age = birthDate ? ageOn(birthDate, calendarDateIn(now)) : null;
  if (age === null) return "NO_BIRTH_DATE";
  if (age < YOUTH_MIN_AGE) return "UNDER_13";
  return age >= YOUTH_ADULT_AGE ? "ADULT" : null;
}

/** One mailbox, one value: case, a "+tag" and, for Gmail, dots and the googlemail name make no difference. */
export function canonicalEmail(email: string) {
  const value = email.trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at < 1) return value;
  const domain = value.slice(at + 1) === "googlemail.com" ? "gmail.com" : value.slice(at + 1);
  const local = value.slice(0, at).split("+")[0];
  return `${domain === "gmail.com" ? local.replaceAll(".", "") : local}@${domain}`;
}

/** A birth date showing an age under 13. An unreadable date is not one. */
export function isUnderYouthAge(birthDate: string | null, now: Date) {
  const age = birthDate ? ageOn(birthDate, calendarDateIn(now)) : null;
  return age !== null && age < YOUTH_MIN_AGE;
}

/** A birth date that can't be read counts as under 18. */
export function isYouthMinor(birthDate: string | null, now: Date) {
  const age = birthDate ? ageOn(birthDate, calendarDateIn(now)) : null;
  return age === null || age < YOUTH_ADULT_AGE;
}

export type YouthDecision = { approvedAt: Date | null; declinedAt: Date | null; switchedOffAt: Date | null };

/** For an under-18 account. OFF covers both a declined and a switched-off account. */
export type YouthState = "WAITING" | "ACTIVE" | "OFF";

export function youthState(row: YouthDecision): YouthState {
  if (row.declinedAt || row.switchedOffAt) return "OFF";
  return row.approvedAt ? "ACTIVE" : "WAITING";
}

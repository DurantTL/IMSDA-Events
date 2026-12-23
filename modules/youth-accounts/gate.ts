import "server-only";

import { getPrisma } from "@/lib/prisma";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { isYouthMinor, youthState, type YouthDecision } from "@/modules/youth-accounts/domain";

/** The checks the shared account and role reads use. Kept small: every signed-in request passes through them. */

export const youthGateSelect = {
  sealedBirthDate: true,
  approvedAt: true,
  declinedAt: true,
  switchedOffAt: true,
} as const;

type GateRow = YouthDecision & { sealedBirthDate: string };

export async function youthAccountsEnabled() {
  const row = await getPrisma().platformSettings.findUnique({ where: { id: "platform" }, select: { youthAccountsEnabled: true } });
  return row?.youthAccountsEnabled === true;
}

/** Whether this is the account of someone under 18. Such an account never holds a club, coordinator or instructor role. */
export function isMinorYouth(row: { sealedBirthDate: string } | null | undefined, now = new Date()) {
  return Boolean(row) && isYouthMinor(openBirthDateOrNull(row!.sealedBirthDate), now);
}

/**
 * Whether the account must reach nothing yet: under 18 and not approved, switched off, or the feature is off.
 * An account with no youth row is never held, and nothing extra is read for it.
 */
export async function isYouthAccountHeld(row: GateRow | null | undefined, now = new Date()) {
  if (!row || !isMinorYouth(row, now)) return false;
  return youthState(row) !== "ACTIVE" || !(await youthAccountsEnabled());
}

import { z } from "zod";
import type { ClubDirectContact } from "@/modules/club-rosters/domain";

/**
 * A family's own choice about direct contact from the conference youth director (#1685), as pure rules. The family can
 * allow it or remove it, as often as they like. It only controls whether the youth director may contact them directly;
 * the youth stays in the Youth directory either way.
 */

/** The membership application, whose private link tells us which email the family used. */
export const MEMBERSHIP_APPLICATION_TEMPLATE_KEY = "pathfinder_membership_application";

export const familyContactChoiceSchema = z.object({
  memberId: z.string().trim().min(1).max(64),
  allow: z.boolean(),
}).strict();

export type FamilyContactChoice = z.infer<typeof familyContactChoiceSchema>;

/** What a family's choice stores: allowing is AGREED, removing is WITHDRAWN (removing never needs the box to have been checked first). */
export function directContactForFamilyChoice(allow: boolean): ClubDirectContact {
  return allow ? "AGREED" : "WITHDRAWN";
}

export function familyContactStatusText(value: ClubDirectContact | null): string {
  if (value === "AGREED") return "The youth director may contact your family directly.";
  if (value === "DECLINED" || value === "WITHDRAWN") return "The youth director may not contact your family directly.";
  return "You have not been asked yet. The youth director may not contact your family directly until you allow it.";
}

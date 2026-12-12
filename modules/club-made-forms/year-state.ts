import "server-only";

import { getPrisma } from "@/lib/prisma";
import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { madeFormsLeaderOnly } from "@/modules/club-made-forms/access";

/**
 * Whether a club has a club-made form from before the current club year that "Start the new year" (#1323) has not moved
 * into Past years yet (#2099). It lets the Forms page show the button when only club-made forms are from earlier years.
 * A draft always counts as the current year, so only a form that was sent (or closed) can be earlier. Reads one id.
 */
export async function hasUnmovedMadeForms(viewer: ClubFormsViewer, organizationId: string, currentClubYear: string, startedClubYear: string | null) {
  madeFormsLeaderOnly(viewer, organizationId);
  const found = await getPrisma().clubMadeForm.findFirst({
    where: { organizationId, status: { not: "DRAFT" }, clubYear: { lt: currentClubYear, ...(startedClubYear ? { gte: startedClubYear } : {}) } },
    select: { id: true },
  });
  return found !== null;
}

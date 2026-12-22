import "server-only";

import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { getParentIntakeView } from "@/modules/parent-signups/intake";

/** What the director's event page shows about parent sign-up (#485). A failed read hides the card, never the page. */
export async function loadParentSignupCard(organizationId: string, eventId: string) {
  try {
    const [intake, waiting] = await Promise.all([
      getParentIntakeView(organizationId, eventId),
      getPrisma().clubParentSubmission.count({ where: { organizationId, eventId, status: "PENDING" } }),
    ]);
    return { intake, waiting };
  } catch (error) {
    logError("The parent sign-up card could not be loaded.", error);
    return null;
  }
}

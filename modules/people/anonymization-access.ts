import "server-only";

import { AccessDeniedError, requireAuthenticatedUser } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { isDisclosureAllowed, staffIdentityAudience } from "@/modules/people/disclosure-matrix";

/**
 * Who may anonymize a person (#1519): a system administrator only, decided by the disclosure matrix
 * (editing the anonymization record is global-reach). There is no second approver.
 */
export async function requirePersonAnonymizationPermission() {
  const user = requireAuthenticatedUser(await getCurrentSession());
  if (!isDisclosureAllowed("ANONYMIZATION_RECORD", staffIdentityAudience(user), "EDIT")) {
    throw new AccessDeniedError("System administrator access is required to anonymize a person.", 403, "PERMISSION_DENIED");
  }
  return user;
}

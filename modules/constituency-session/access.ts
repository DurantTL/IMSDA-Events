import "server-only";

import { requireSystemAdministrator } from "@/modules/organizations/access";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { CONSTITUENCY_MODULE_KEY } from "@/modules/constituency-session/domain";

export class ConstituencyError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "MODULE_DISABLED"
      | "EVENT_NOT_FOUND"
      | "DELEGATE_NOT_FOUND"
      | "INVALID_IMPORT"
      | "PREVIEW_CHANGED"
      | "NOTHING_TO_IMPORT"
      | "EMAIL_IN_USE"
      | "NAME_IN_USE"
      | "INVALID_ALTERNATE"
      | "REQUEST_TOO_LARGE"
      | "CHECK_IN_REFUSED"
      | "CLICKER_IN_USE"
      | "INVALID_CLICKER"
      | "RESET_NOT_CONFIRMED"
      | "BADGE_INVALID",
    public readonly status: 400 | 404 | 409 | 413,
  ) {
    super(message);
    this.name = "ConstituencyError";
  }
}

/**
 * The one server-side gate for every constituency session route and page action. Only a conference system administrator
 * (no event role, no new role), and then only for an event where a system administrator has turned the module on: a module
 * that is off answers 404 and no delegate is read.
 */
export async function requireConstituencyAccess(eventId: string) {
  const user = await requireSystemAdministrator("Only a system administrator can use the constituency session list.");
  if (!(await isModuleEnabled(eventId, CONSTITUENCY_MODULE_KEY))) {
    throw new ConstituencyError("The constituency session is not turned on for this event.", "MODULE_DISABLED", 404);
  }
  return user;
}

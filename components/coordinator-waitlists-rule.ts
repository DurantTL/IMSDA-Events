import { systemRoleText } from "@/modules/access/role-descriptions";

export const COORDINATOR_ROLE_LABEL = systemRoleText.AREA_COORDINATOR.name;

/**
 * Whether the coordinator task tabs include Waitlists (#599). Decided the way the portal layout decides its chrome (#1165):
 * the account counts only when its second step is not pending, and a staff act-as never reads as a real coordinator grant.
 * Only a real coordinator is offered Waitlists. The name, role and act-as wording in the top bar are `accountShellModel`'s.
 */
export function coordinatorShowsWaitlists(input: {
  account: { displayName: string } | null;
  secondStepPending: boolean;
  actingAs: boolean;
  /** The account's own current Area Coordinator grant. */
  isCoordinator: boolean;
}): boolean {
  if (input.actingAs) return false;
  return Boolean(input.secondStepPending ? null : input.account) && input.isCoordinator;
}

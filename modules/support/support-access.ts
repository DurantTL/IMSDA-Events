import "server-only";

import { isActiveClubsAdministrator, isActiveYouthAdministrator } from "@/modules/access/admin-roles";
import type { SupportTeam } from "@/modules/support/problem-report-domain";

/** What a staff member may see: every request, or only those for these teams. */
export type SupportScope = "all" | SupportTeam[];

/** Read from the grants on every call, so a revoke applies at once. Null: no access to support requests. */
export async function supportScopeFor(user: { id: string; globalRole?: string | null }): Promise<SupportScope | null> {
  if (user.globalRole === "SYSTEM_ADMIN") return "all";
  const [youth, clubs] = await Promise.all([isActiveYouthAdministrator(user.id), isActiveClubsAdministrator(user.id)]);
  const teams: SupportTeam[] = [...(youth ? ["YOUTH" as const] : []), ...(clubs ? ["CLUBS" as const] : [])];
  return teams.length > 0 ? teams : null;
}

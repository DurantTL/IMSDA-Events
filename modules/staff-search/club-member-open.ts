import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { memberScopeWhere, resolveMemberSearchScope } from "@/modules/staff-search/service";
import { staffClubHref, staffClubMemberRowHref, youthDirectoryClubHref } from "@/modules/staff-search/domain";

/**
 * Opening a club member from the header search (#2105). The result's link comes here: the viewer's scope is read again, the
 * member is looked up under that scope's filter (so a row outside it is the same as no row), one audit entry is written
 * (who, which member, which club; never the words searched), and the caller redirects to the page. Null means "not found".
 * A request that did not come from this site (`sameOrigin: false`) writes no entry and goes to the club page without the member's row.
 */
export async function openClubMemberFromSearch(user: { id: string; globalRole?: string | null }, memberId: string, now = new Date(), options: { sameOrigin?: boolean } = {}): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(memberId)) return null;
  const scope = await resolveMemberSearchScope(user);
  if (!scope) return null;
  // A system administrator or Clubs Administrator may follow a link to a past member too; a Youth Admin only to a directory row.
  const member = await getPrisma().clubRosterMember.findFirst({
    where: { AND: [{ id: memberId }, memberScopeWhere(scope, now, true)] },
    select: { id: true, clubYear: true, organization: { select: { id: true } } },
  });
  if (!member) return null;
  const clubPage = scope === "youth" ? youthDirectoryClubHref(member.organization.id) : staffClubHref(member.organization.id);
  if (options.sameOrigin === false) return clubPage;
  await writeAuditLog({
    actorUserId: user.id,
    action: "CLUB_MEMBER_OPENED_FROM_SEARCH",
    entityType: "ClubRosterMember",
    entityId: member.id,
    summary: "Opened a club member from the header search.",
    metadata: { organizationId: member.organization.id, clubYear: member.clubYear, viewerScope: scope },
  });
  return scope === "youth" ? clubPage : staffClubMemberRowHref(member.organization.id, member.id, member.clubYear, clubYearFor(now));
}

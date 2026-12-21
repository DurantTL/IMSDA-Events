import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { RosterExportBuilder } from "@/components/roster-export-builder";
import { StaffPageHeader } from "@/components/staff-page-header";
import { getCurrentSession } from "@/modules/access/current-session";
import { resolveAreaClubYear } from "@/modules/club-reports/area-club-year";
import { yearLabel } from "@/modules/club-rosters/home-view";
import { staffClubExportMarks } from "@/modules/organizations/access";
import { ALL_CLUB_KINDS } from "@/modules/organizations/area-coordinator-ministries-domain";
import { listClubsForArea } from "@/modules/organizations/area-coordinators";

export const metadata: Metadata = { title: "Export rosters" };
export const dynamic = "force-dynamic";

/**
 * Roster export for conference staff (#2267): the Area Coordinator's column builder and closed column list over every
 * club. Open to a system administrator, Clubs Administrator or Youth Admin; the route checks the same gate again and
 * logs every preview and download. Birth dates and contact details are never offered.
 */
export default async function StaffRosterExportPage({ searchParams }: { searchParams: Promise<{ club?: string; year?: string }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  const marks = await staffClubExportMarks(user);
  if (!marks) redirect("/no-access");
  // A Youth Admin who is not a Clubs Administrator cannot open the Club summary, so Back goes to the Youth directory.
  const youthOnly = Boolean(marks.viaYouthAdministrator);
  const params = await searchParams;
  const clubYear = resolveAreaClubYear(params.year);
  const clubs = (await listClubsForArea(ALL_CLUB_KINDS)).map((club) => ({ id: club.organizationId, name: club.name }));
  const requested = params.club;
  const found = Boolean(requested) && clubs.some((club) => club.id === requested);
  const missing = Boolean(requested) && !found;
  return (
    <section className="page-stack">
      <AdminPageHeader path="/admin/clubs/roster-export" year={clubYear} back={youthOnly ? { href: "/admin/youth", label: "Back to Youth directory" } : undefined} />
      <StaffPageHeader description={`Club year ${yearLabel(clubYear)}. Choose clubs and columns for a roster CSV. Every download is logged. Birth dates and contact details are never included.`} />
      <RosterExportBuilder coordinator={{
        clubs,
        initialClubIds: found && requested ? [requested] : [],
        clubYear,
        endpoint: "/api/admin/club-reports/roster-export",
        // Sterling status is for system administrators only.
        ...(marks.viaClubsAdministrator || marks.viaYouthAdministrator ? { excludeColumns: ["sterling"] } : {}),
        ...(missing ? { startPicking: true, notice: "That club isn't available. Choose clubs below." } : {}),
      }} />
    </section>
  );
}

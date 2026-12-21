import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { RecordsExportBuilder } from "@/components/records-export-builder";
import { StaffPageHeader } from "@/components/staff-page-header";
import { getCurrentSession } from "@/modules/access/current-session";
import { resolveAreaClubYear } from "@/modules/club-reports/area-club-year";
import { clubYearMonths, reportMonthLabel } from "@/modules/club-reports/domain";
import { yearLabel } from "@/modules/club-rosters/home-view";
import { staffClubExportMarks } from "@/modules/organizations/access";
import { ALL_CLUB_KINDS } from "@/modules/organizations/area-coordinator-ministries-domain";
import { listClubsForArea } from "@/modules/organizations/area-coordinators";

export const metadata: Metadata = { title: "Export Monthly Records and Points" };
export const dynamic = "force-dynamic";

/**
 * Export Monthly Records and Points for conference staff (#2267): the Area Coordinator's builder (clubs, a month range,
 * a layout and columns, preview, download) over every club. Open to a system administrator, Clubs Administrator or
 * Youth Admin; the route checks the same gate again and logs every download.
 */
export default async function StaffRecordsExportPage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  const marks = await staffClubExportMarks(user);
  if (!marks) redirect("/no-access");
  // A Youth Admin who is not a Clubs Administrator cannot open the Club summary, so Back goes to the Youth directory.
  const youthOnly = Boolean(marks.viaYouthAdministrator);
  const params = await searchParams;
  const clubYear = resolveAreaClubYear(params.year);
  const clubs = (await listClubsForArea(ALL_CLUB_KINDS)).map((club) => ({ id: club.organizationId, name: club.name }));
  const months = clubYearMonths(clubYear).map((value) => ({ value, label: reportMonthLabel(value) }));
  return (
    <section className="page-stack">
      <AdminPageHeader path="/admin/clubs/records-export" year={clubYear} back={youthOnly ? { href: "/admin/youth", label: "Back to Youth directory" } : undefined} />
      <StaffPageHeader description={`Club year ${yearLabel(clubYear)}. Choose clubs, months, layout and columns for Monthly Records and Points. Every download is logged. The file holds club-level points and statuses and, only if you choose it, the club's director names. It never holds members, signers, attendance or Sterling data.`} />
      <RecordsExportBuilder clubYear={clubYear} clubs={clubs} endpoint="/api/admin/club-reports/records-export" months={months} />
    </section>
  );
}

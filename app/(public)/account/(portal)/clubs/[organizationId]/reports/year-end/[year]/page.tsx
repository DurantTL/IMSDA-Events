import { DataKeyUnavailableError } from "@/lib/secret-box";
import { BIRTH_DATE_LOCKED_TEXT } from "@/modules/club-rosters/birth-dates-text";
import type { Metadata } from "next";
import { ClubSetupHelp } from "@/components/role-setup-help";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { ClubYearEndReportForm } from "@/components/club-year-end-report-form";
import { getClubRoleAccessForPage } from "@/modules/club-rosters/access";
import {
  formatReportYearDueDate,
  isReportYearReportable,
  isYearEndLockedForClub,
  reportYearSpanLabel,
} from "@/modules/club-reports/year-end-domain";
import { getYearEndView } from "@/modules/club-reports/year-end-repository";
import { clubAccessClosed } from "@/components/club-access-closed";

export const metadata: Metadata = { title: "Year-End Report" };
export const dynamic = "force-dynamic";

export default async function ClubYearEndReportPage({ params }: { params: Promise<{ organizationId: string; year: string }> }) {
  const { organizationId, year } = await params;
  const access = await getClubRoleAccessForPage(organizationId);
  if (access.state !== "OK") return clubAccessClosed(access);
  const backHref = `/account/clubs/${organizationId}/records`;
  if (!access.capabilities.submitReports) {
    return (
      <>
        <BackLink href={backHref}>Back to Monthly Records</BackLink>
        <p className="public-manage-empty">The Year-End Report is filed by the club&apos;s director, deputy, or reporter.</p>
        <ClubSetupHelp base={`/account/clubs/${organizationId}`} context="the Year-End Report" id="year-end-role" />
      </>
    );
  }
  const now = new Date();
  if (!isReportYearReportable(year, now)) notFound();
  // The pre-filled counts need the roster's birth dates: while the personal-data key is unavailable the report is not shown
  // with numbers that would look right and not be (#1652).
  const loaded = await getYearEndView(organizationId, year, now).catch((error: unknown) => {
    if (error instanceof DataKeyUnavailableError) return "LOCKED" as const;
    throw error;
  });
  if (loaded === "LOCKED") {
    return (
      <>
        <BackLink href={backHref}>Back to Monthly Records</BackLink>
        <p className="public-manage-empty">The Year-End Report can&apos;t be shown right now because birth dates are locked. {BIRTH_DATE_LOCKED_TEXT}. Try again in a few minutes.</p>
      </>
    );
  }
  const view = loaded;
  const report = view.report;
  const status = report?.status ?? null;

  return (
    <>
      <BackLink href={backHref}>Back to Monthly Records</BackLink>
      <ClubYearEndReportForm
        clubKind={access.club.clubKind}
        dueLabel={formatReportYearDueDate(year)}
        endpoint={`/api/attendee/clubs/${encodeURIComponent(organizationId)}/year-end-reports/${year}`}
        initialContact={{
          contactName: report?.contactName ?? "",
          contactWorkPhone: report?.contactWorkPhone ?? "",
          contactHomePhone: report?.contactHomePhone ?? "",
          contactCellPhone: report?.contactCellPhone ?? "",
          contactEmail: report?.contactEmail ?? "",
        }}
        initialResolved={view.resolved ?? report!.resolved}
        initialUpdatedAt={report?.updatedAt ?? null}
        late={report?.late ?? false}
        prefillMeta={view.prefillMeta}
        readOnly={status ? isYearEndLockedForClub(status) : false}
        reportYear={year}
        spanLabel={reportYearSpanLabel(year)}
        status={status}
      />
    </>
  );
}

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { MasterGuideChecklist } from "@/components/master-guide-checklist";
import { MasterGuideRecords } from "@/components/master-guide-records";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { calendarDateOf } from "@/modules/club-rosters/domain";
import { canManageMasterGuide, isChecklistEditable, masterGuideStatusLabels } from "@/modules/master-guide/domain";
import { loadCandidateRelatedRecords } from "@/modules/master-guide/related-records";
import { loadCandidateChecklist } from "@/modules/master-guide/repository";

export const metadata: Metadata = { title: "Master Guide checklist" };
export const dynamic = "force-dynamic";

/**
 * One candidate's requirement checklist (#1698), for the same people as the candidate list: the club's director and deputy
 * (and staff acting as the director), only while the club has the feature on. Another club's candidate is "not found".
 */
export default async function MasterGuideChecklistPage({ params }: { params: Promise<{ organizationId: string; candidateId: string }> }) {
  const { organizationId, candidateId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state === "NO_ROSTER") notFound();
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!canManageMasterGuide(access.capabilities)) notFound();
  const candidate = await loadCandidateChecklist(organizationId, candidateId);
  if (!candidate) notFound();
  const records = await loadCandidateRelatedRecords(organizationId, candidateId, access.capabilities);
  const editable = isChecklistEditable(candidate.status);
  return (
    <>
      <BackLink href={`/account/clubs/${organizationId}/master-guide`}>Back to Master Guide tracking</BackLink>
      <section aria-labelledby="master-guide-checklist-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">Master Guide checklist</p>
          <h2 id="master-guide-checklist-heading" translate="no">{candidate.name}</h2>
        </div>
        <p className="quiet-copy">{masterGuideStatusLabels[candidate.status]}</p>
        {records && <MasterGuideRecords organizationId={organizationId} records={records} />}
        <MasterGuideChecklist
          candidateId={candidate.id}
          checklist={candidate.checklist}
          editable={editable}
          organizationId={organizationId}
          today={calendarDateOf(new Date())}
        />
      </section>
    </>
  );
}

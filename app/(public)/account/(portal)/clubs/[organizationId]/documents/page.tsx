import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubDocuments } from "@/components/club-documents";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import {
  CLUB_DOCUMENTS_PER_CLUB_MAX,
  CLUB_DOCUMENTS_TOTAL_MAX_BYTES,
  CLUB_DOCUMENTS_TOTAL_MAX_LABEL,
  documentTypeLabels,
  formatDocumentSize,
} from "@/modules/club-documents/domain";
import { loadClubDocuments } from "@/modules/club-documents/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Club documents" };
export const dynamic = "force-dynamic";

/**
 * The optional documents page (#1708): the club's own files (bylaws, budgets, plans). Only the club's director and deputy
 * (and staff acting as the director), and only while the club has switched documents on in Club settings; anyone else, and a
 * club that has not, gets "not found". No other club or role can see a file.
 */
export default async function ClubDocumentsPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const list = await loadClubDocuments(organizationId, access.capabilities);
  if (!list) notFound();
  const base = `/account/clubs/${organizationId}`;
  const cards = list.documents.map((document) => ({
    id: document.id,
    displayName: document.displayName,
    typeLabel: documentTypeLabels[document.contentType] ?? "File",
    sizeLabel: formatDocumentSize(document.byteSize),
    addedLabel: formatInConferenceTime(document.createdAt, { dateStyle: "medium", zoneLabel: false }),
  }));
  const full = list.documents.length >= CLUB_DOCUMENTS_PER_CLUB_MAX || list.usedBytes >= CLUB_DOCUMENTS_TOTAL_MAX_BYTES;
  const usageLabel = `${formatDocumentSize(list.usedBytes)} used of ${CLUB_DOCUMENTS_TOTAL_MAX_LABEL}.`;
  return (
    <>
      <BackLink href={`${base}/tools`}>Back to Club tools</BackLink>
      <section aria-labelledby="club-documents-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <h2 id="club-documents-heading">Club documents</h2>
        </div>
        <p className="quiet-copy">
          Keep your club&apos;s own files here, such as bylaws, budgets and plans. Only your director and deputy, or conference staff acting as your director, can see,
          download or delete them: no other club, registrar, reporter or Area Coordinator can. A file stays until you
          delete it. You can turn this off in <a href={`${base}/club-info#club-optional-features`}>Club settings</a>; your files are kept.
        </p>
        <ClubDocuments documents={cards} full={full} organizationId={organizationId} usageLabel={usageLabel} />
      </section>
    </>
  );
}

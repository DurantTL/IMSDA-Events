import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { ClubOutingForm } from "@/components/club-outing-form";
import { clubAccessClosed } from "@/components/club-access-closed";
import { clubLeaderViewerFromAccess } from "@/modules/club-forms/access";
import { isClubFormsRole } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { getOutingForEdit } from "@/modules/club-forms/outings";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Edit outing permission slip", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Edits an outing's details and questions (#2146), for an outing postponed or set up wrong before any slip went out.
 * Once a slip has been sent, or the outing is closed, this says so and offers Copy instead.
 */
export default async function EditOutingPage({ params }: { params: Promise<{ organizationId: string; outingId: string }> }) {
  const { organizationId, outingId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!isClubFormsRole(access.club.role)) notFound();
  const viewer = clubLeaderViewerFromAccess(access);
  const base = `/account/clubs/${organizationId}/forms`;
  const outingHref = `${base}/outings/${encodeURIComponent(outingId)}`;
  const result = await getOutingForEdit(viewer, organizationId, outingId).then(
    (initial) => ({ initial, locked: false as const }),
    (error: unknown) => {
      if (error instanceof ClubFormError && error.code === "OUTING_NOT_FOUND") return null;
      if (error instanceof ClubFormError && (error.code === "OUTING_LOCKED" || error.code === "OUTING_CLOSED")) return { initial: null, locked: true as const };
      throw error;
    },
  );
  if (!result) notFound();
  if (result.locked) {
    return (
      <>
        <BackLink href={outingHref}>Back to the outing</BackLink>
        <section className="public-manage-card" data-testid="outing-edit-locked">
          <h2>This outing can&apos;t be changed</h2>
          <p>Slips for this outing have been sent, or it is closed, so families keep the details they were sent. To change the date or details, copy it for a new outing.</p>
          <div className="intro-actions">
            <Link className="secondary-button" href={`${base}/outings/new?copy=${encodeURIComponent(outingId)}`}>Copy for a new outing</Link>
          </div>
        </section>
      </>
    );
  }
  return (
    <>
      <BackLink href={outingHref}>Back to the outing</BackLink>
      <section className="public-manage-card">
        <p className="public-registration-eyebrow">{access.club.name}</p>
        <h2>Edit outing permission slip</h2>
        <p>You can change the details and questions until you send the first slip. After that, families keep what they were sent.</p>
      </section>
      <ClubOutingForm formsHref={base} initial={result.initial} organizationId={organizationId} outingId={outingId} />
    </>
  );
}

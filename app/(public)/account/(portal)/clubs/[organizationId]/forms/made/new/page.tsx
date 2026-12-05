import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubMadeFormBuilder } from "@/components/club-made-form-builder";
import { isClubFormsRole } from "@/modules/club-forms/domain";
import { SampleFormChoices } from "@/components/club-made-form-extras";
import { madeFormsViewerFromAccess } from "@/modules/club-made-forms/access";
import { listActiveMadeFormSamples } from "@/modules/club-made-forms/samples";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "New club-made form", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** A director's new club-made form (#2098): name, note and questions, saved as a draft. */
export default async function NewClubMadeFormPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!isClubFormsRole(access.club.role)) notFound();
  const base = `/account/clubs/${organizationId}/forms`;
  const made = madeFormsViewerFromAccess(access);
  if ("refused" in made) {
    return (
      <>
        <BackLink href={base}>Back to club forms</BackLink>
        <section className="public-manage-card" data-testid="made-forms-refused"><p>{made.refused}</p></section>
      </>
    );
  }
  const samples = await listActiveMadeFormSamples(made.viewer, organizationId);
  return (
    <>
      <BackLink href={base}>Back to club forms</BackLink>
      {samples.length > 0 && (
        <section aria-labelledby="made-form-samples-heading" className="public-manage-card">
          <h2 id="made-form-samples-heading">Start from a sample</h2>
          <p className="field-help">The conference offers these ready-made forms. Choosing one makes a draft of your own that you can change before you send it. Changes to a sample later never change your draft.</p>
          <SampleFormChoices formsHref={base} organizationId={organizationId} samples={samples} />
        </section>
      )}
      <section className="public-manage-card">
        <p className="public-registration-eyebrow">{access.club.name}</p>
        <h2>New club-made form</h2>
        <p>Name your form, add a note for families and list your questions. Save it as a draft, then choose the families to send it to. Only your club&apos;s director and deputy can see the answers.</p>
      </section>
      <ClubMadeFormBuilder formsHref={base} organizationId={organizationId} />
    </>
  );
}

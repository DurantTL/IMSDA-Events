import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SharedFormsTable } from "@/components/club-made-form-shared";
import { CoordinatorSectionHeading } from "@/components/coordinator-section-heading";
import { resolveCoordinatorHelper } from "@/modules/club-made-forms/access";
import { listFormsSharedWithHelper } from "@/modules/club-made-forms/help-access";

export const metadata: Metadata = { title: "Shared with you", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Club-made forms a club has asked this Area Coordinator to help with (#2099). It lists only forms named in the person's
 * own live grants, with no answers. An Area Coordinator on their own account sees it; anyone else, including staff acting as
 * a coordinator, gets "not found". The page checks for itself because layouts do not re-run on navigation.
 */
export default async function SharedFormsPage() {
  const helper = await resolveCoordinatorHelper();
  if (!helper) notFound();
  const forms = await listFormsSharedWithHelper(helper);
  return (
    <section className="public-manage-card page-stack">
      <CoordinatorSectionHeading eyebrow="Club coordination" title="Shared with you">
        <p>Forms a club made and asked you to help with. You can read the answers until the time the club chose ends, and nothing else of the club&apos;s forms.</p>
      </CoordinatorSectionHeading>
      {forms.length === 0
        ? <p className="field-help">No club has shared a form with you right now.</p>
        : <SharedFormsTable base="/account/area-clubs/shared-forms" forms={forms} />}
    </section>
  );
}

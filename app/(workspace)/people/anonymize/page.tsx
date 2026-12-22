import type { Metadata } from "next";
import { formatPersonName } from "@/lib/person-name";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { PersonAnonymizationForm } from "@/components/person-anonymization-form";
import { PersonAnonymizationSearch } from "@/components/person-anonymization-search";
import styles from "@/components/person-anonymization.module.css";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { getCurrentSession } from "@/modules/access/current-session";
import { PERSON_ANONYMIZED_REPLACEMENTS } from "@/modules/people/anonymization";
import {
  AnonymizationScreenError,
  openPersonForAnonymization,
  type AnonymizationPreview,
} from "@/modules/people/anonymization-staff";
import { isDisclosureAllowed, staffIdentityAudience } from "@/modules/people/disclosure-matrix";

export const metadata: Metadata = { title: "Anonymize a person" };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/**
 * Carry out an approved anonymization request (#1519). System administrators only; the page and the route both check
 * the disclosure matrix. Each real use is a human decision: the screen shows what will change and takes a reason and a
 * typed confirmation, with no second approver. The server action is `modules/people/anonymization.ts`, unchanged.
 */
export default async function AnonymizePersonPage({ searchParams }: { searchParams: Promise<{ person?: string | string[] }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!isDisclosureAllowed("ANONYMIZATION_RECORD", staffIdentityAudience(user), "EDIT")) redirect("/no-access");

  const params = await searchParams;
  const personId = first(params.person).trim();
  let preview: AnonymizationPreview | null = null;
  let notice = "";
  try {
    if (personId) preview = await openPersonForAnonymization(user.id, personId);
  } catch (error) {
    if (!(error instanceof AnonymizationScreenError)) throw error;
    notice = error.message;
  }

  return (
    <section className="page-stack">
      <PageHeader
        title="Anonymize a person"
        description="For an approved deletion request only. Find the person, check what will change, then confirm. This replaces their name, email and phone, deletes uploaded form files on registrations with nobody else on them, and cannot be undone from this screen."
      />
      <div className={styles.stack}>
        <section className={styles.section} aria-labelledby="anonymize-find-heading">
          <h2 id="anonymize-find-heading" className={styles.title}>Find the person</h2>
          <PersonAnonymizationSearch />
          {notice ? <p className={styles.warning} role="alert">{notice}</p> : null}
        </section>

        {preview ? (
          <section className={styles.section} aria-labelledby="anonymize-review-heading">
            <h2 id="anonymize-review-heading" className={styles.title}>{preview.anonymized ? "This person" : "Review before you confirm"}</h2>
            {preview.anonymized ? null : (
              <div className={styles.panels}>
                <div className={styles.panel}>
                  <h3 className={styles.panelTitle}>Will be replaced</h3>
                  <ul className={styles.facts}>
                    <li>Name: <span translate="no">{preview.current.name}</span> becomes <span translate="no">{formatPersonName(PERSON_ANONYMIZED_REPLACEMENTS)}</span></li>
                    <li>Email: <span translate="no">{preview.current.email ?? "none on file"}</span> is removed</li>
                    <li>Phone: <span translate="no">{preview.current.phone ?? "none on file"}</span> is removed</li>
                  </ul>
                </div>
                <div className={styles.panel}>
                  <h3 className={styles.panelTitle}>Stays as it is</h3>
                  <ul className={styles.facts}>
                    <li>Registrations ({preview.registrationCount} held by this person)</li>
                    <li>Payments and the money ledger</li>
                    <li>Consent and acknowledgment evidence</li>
                    <li>The audit history</li>
                  </ul>
                  <p className={styles.text}>Names and contact details already copied into a registration are not changed by this.</p>
                </div>
                <div className={styles.panel}>
                  <h3 className={styles.panelTitle}>Uploaded form files</h3>
                  <ul className={styles.facts}>
                    <li>Will be deleted: {preview.formFiles.toDelete}</li>
                    <li>Kept by a retention hold: {preview.formFiles.keptOnHold}</li>
                    <li>Not deleted, on shared registrations, check by hand: {preview.formFiles.onSharedRegistrations}</li>
                  </ul>
                </div>
              </div>
            )}
            <PersonAnonymizationForm key={preview.personId} personId={preview.personId} alreadyAnonymized={preview.anonymized} mergedRecords={preview.mergedRecords} />
          </section>
        ) : null}
      </div>
    </section>
  );
}

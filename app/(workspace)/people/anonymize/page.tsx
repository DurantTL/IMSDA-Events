import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { PersonAnonymizationForm } from "@/components/person-anonymization-form";
import styles from "@/components/person-anonymization.module.css";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { getCurrentSession } from "@/modules/access/current-session";
import { PERSON_ANONYMIZED_REPLACEMENTS } from "@/modules/people/anonymization";
import {
  ANONYMIZATION_SEARCH_MIN_LENGTH,
  AnonymizationScreenError,
  openPersonForAnonymization,
  searchPeopleForAnonymization,
  type AnonymizationPreview,
  type AnonymizationSearchResult,
} from "@/modules/people/anonymization-staff";
import { isDisclosureAllowed, staffIdentityAudience } from "@/modules/people/disclosure-matrix";

export const metadata: Metadata = { title: "Anonymize a person" };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/**
 * Carry out an approved anonymization request (#1519). System administrators only; the page and the route both check
 * the disclosure matrix. Each real use is a human decision: the screen shows what will change and takes a reason and a
 * typed confirmation, with no second approver. The server action is `modules/people/anonymization.ts`, unchanged.
 */
export default async function AnonymizePersonPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; person?: string | string[] }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!isDisclosureAllowed("ANONYMIZATION_RECORD", staffIdentityAudience(user), "EDIT")) redirect("/no-access");

  const params = await searchParams;
  const query = first(params.q).trim();
  const personId = first(params.person).trim();
  let results: AnonymizationSearchResult[] = [];
  let preview: AnonymizationPreview | null = null;
  let notice = "";
  try {
    if (personId) preview = await openPersonForAnonymization(user.id, personId);
    else if (query) results = (await searchPeopleForAnonymization(user.id, query)).results;
  } catch (error) {
    if (!(error instanceof AnonymizationScreenError)) throw error;
    notice = error.message;
  }

  return (
    <section className="page-stack">
      <PageHeader
        title="Anonymize a person"
        description="For an approved deletion request only. Find the person, check what will change, then confirm. This replaces their name, email and phone and cannot be undone from this screen."
      />
      <div className={styles.stack}>
        <section className={styles.section} aria-labelledby="anonymize-find-heading">
          <h2 id="anonymize-find-heading" className={styles.title}>Find the person</h2>
          <form method="get" action="/people/anonymize" className={styles.section}>
            <label className={styles.label} htmlFor="anonymize-q">
              Name or email ({ANONYMIZATION_SEARCH_MIN_LENGTH} characters or more)
              <span className={styles.row}>
                <input id="anonymize-q" name="q" type="search" className={styles.input} defaultValue={query} maxLength={100} autoComplete="off" />
                <button type="submit" className="secondary-button">Search</button>
              </span>
            </label>
            <p className={styles.help}>Each search and each person you open is recorded in the audit log.</p>
          </form>
          {notice ? <p className={styles.warning} role="alert">{notice}</p> : null}
          {query && !personId && !notice && results.length === 0 ? <p className={styles.text} role="status">No one matches that search.</p> : null}
          {results.length > 0 ? (
            <ul className={styles.list}>
              {results.map((result) => (
                <li key={result.personId} className={styles.card}>
                  <span>
                    <strong translate="no">{result.name}</strong>
                    {result.email ? <span className={styles.meta} translate="no"> · {result.email}</span> : null}
                    {result.anonymized ? <span className={styles.meta}> · Already anonymized</span> : null}
                  </span>
                  <a className="secondary-button" href={`/people/anonymize?person=${encodeURIComponent(result.personId)}`}>Review</a>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        {preview ? (
          <section className={styles.section} aria-labelledby="anonymize-review-heading">
            <h2 id="anonymize-review-heading" className={styles.title}>Review before you confirm</h2>
            <div className={styles.panels}>
              <div className={styles.panel}>
                <h3 className={styles.panelTitle}>Will be replaced</h3>
                <ul className={styles.facts}>
                  <li>Name: <span translate="no">{preview.current.name}</span> becomes <span translate="no">{PERSON_ANONYMIZED_REPLACEMENTS.firstName} {PERSON_ANONYMIZED_REPLACEMENTS.lastName}</span></li>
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
              </div>
            </div>
            {preview.anonymized ? (
              <p className={styles.warning} role="status">This person has already been anonymized. Nothing more can be changed here.</p>
            ) : (
              <>
                <p className={styles.warning}>This cannot be undone from this screen. Make sure the deletion request is approved first.</p>
                <PersonAnonymizationForm personId={preview.personId} />
              </>
            )}
          </section>
        ) : null}
      </div>
    </section>
  );
}

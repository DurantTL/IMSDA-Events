import Link from "next/link";
import { Plus } from "lucide-react";
import { MadeFormListTable } from "@/components/club-made-form-tables";
import type { MadeFormListRow } from "@/modules/club-made-forms/repository";
import styles from "./club-made-form-extras.module.css";

/**
 * The Forms tab's club-made forms (#2098): forms the club's own director built, kept apart from the conference's club
 * forms. Only the club's director and deputy see this section, and nobody outside the club can open the answers.
 */
export function ClubMadeFormsSection({ base, organizationId, forms, pastYears = [], refused }: {
  base: string;
  organizationId: string;
  forms: MadeFormListRow[];
  /** Forms from earlier club years once the club has started the new year (#2099), newest year first. */
  pastYears?: Array<{ clubYear: string; forms: MadeFormListRow[] }>;
  refused?: string;
}) {
  return (
    <section aria-labelledby="club-made-forms" className="club-form-group" data-testid="club-made-forms">
      <h2 id="club-made-forms">Club-made forms</h2>
      <p className="field-help">Build a simple form of your own, like a camp-out sign-up or shirt sizes, send it to the families you choose and see the answers. Only your club&apos;s director and deputy can see them, unless you ask for help and give one person access to one form.</p>
      <section className="public-manage-card">
        {refused ? (
          <p data-testid="made-forms-refused">{refused}</p>
        ) : (
          <>
            <div className="club-form-template-actions">
              <Link className="primary-button" href={`${base}/made/new`}><Plus aria-hidden="true" size={14} /> New form</Link>
            </div>
            {forms.length === 0
              ? <p className="field-help">{pastYears.length > 0 ? "No club-made forms for this year yet. Choose New form, or copy one from Past years." : "No club-made forms yet. Choose New form to build your first one."}</p>
              : <MadeFormListTable base={base} forms={forms} organizationId={organizationId} />}
            {pastYears.length > 0 && (
              <details data-testid="made-forms-past-years">
                <summary className={styles.pastSummary}>Past years ({pastYears.reduce((total, year) => total + year.forms.length, 0)})</summary>
                {pastYears.map((year) => (
                  <section aria-label={`Club year ${year.clubYear}`} className={styles.pastYear} key={year.clubYear}>
                    <h3>{year.clubYear}</h3>
                    <MadeFormListTable base={base} forms={year.forms} organizationId={organizationId} sortPrefix="madepast" />
                  </section>
                ))}
              </details>
            )}
          </>
        )}
      </section>
    </section>
  );
}

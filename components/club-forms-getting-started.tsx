import Link from "next/link";
import { Plus } from "lucide-react";
import styles from "@/components/club-forms-getting-started.module.css";

/**
 * The Forms tab for a club that has nothing yet: one box that names the three kinds of form and what to do about each,
 * in place of a stack of separate empty boxes. Only the club's director and deputy see this page.
 */
export function ClubFormsGettingStarted({ base }: { base: string }) {
  return (
    <section aria-labelledby="club-forms-getting-started" className="public-manage-card" data-testid="club-forms-getting-started">
      <h2 id="club-forms-getting-started">Getting started with forms</h2>
      <p className={`field-help ${styles.help}`}>There is nothing to fill in yet. Forms show up here in three ways.</p>
      <ul className={styles.list}>
        <li><strong>Conference forms.</strong> The conference office turns each one on when it is needed, and it will be listed here. Nothing to do for now.</li>
        <li><strong>Outing permission slips.</strong> These need the conference&apos;s Off-Premises Permission Slip turned on. Ask a system administrator at the conference office.</li>
        <li><strong>Your own forms.</strong> Build a simple form, like a camp-out sign-up or shirt sizes, and send it to the families you choose.</li>
      </ul>
      <div className="club-form-template-actions">
        <Link className="primary-button" href={`${base}/made/new`}><Plus aria-hidden="true" size={14} /> New form</Link>
      </div>
      <p className={`field-help ${styles.help}`}>Forms you fill in or receive by private link will be listed here.</p>
    </section>
  );
}

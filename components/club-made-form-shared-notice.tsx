import Link from "next/link";
import { staffHasSharedForms } from "@/components/club-made-form-shared-nav";

/**
 * Staff Home's pointer to "Shared with you" (#2099), shown only to a staff member a club has given access to a form.
 * Chrome only: the page opened by this link checks the grant on the server.
 */
export async function SharedFormsNotice({ userId }: { userId: string }) {
  if (!(await staffHasSharedForms(userId))) return null;
  return (
    <section aria-label="Shared with you" className="public-manage-card" data-testid="shared-forms-notice">
      <p>A club has shared a form with you.</p>
      <Link className="secondary-button" href="/home/shared-forms">Open shared with you</Link>
    </section>
  );
}

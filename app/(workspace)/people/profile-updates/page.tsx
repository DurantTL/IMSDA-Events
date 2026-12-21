import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { ProfileUpdatesReview } from "@/components/profile-updates-review";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { getCurrentSession } from "@/modules/access/current-session";
import { listProfileChangesForStaff, parseProfileChangePage } from "@/modules/attendee-accounts/profile-change-staff";
import { isDisclosureAllowed, staffIdentityAudience } from "@/modules/people/disclosure-matrix";

export const metadata: Metadata = { title: "Profile updates" };

/**
 * Attendee profile changes (#1512). System administrators only, gated the way the possible-duplicates queue is
 * (`modules/people/duplicate-match-access.ts`): the profile belongs to a global account, not to one event.
 */
export default async function ProfileUpdatesPage({ searchParams }: { searchParams: Promise<{ page?: string | string[]; account?: string | string[] }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!isDisclosureAllowed("MATCH_CANDIDATE_EVIDENCE", staffIdentityAudience(user), "READ")) redirect("/no-access");

  const query = await searchParams;
  const requestedPage = parseProfileChangePage(query.page);
  // From an "Edit name" link on a club page: open that account's corrections (the lookup is checked and audited again on open).
  const accountParam = Array.isArray(query.account) ? query.account[0] : query.account;
  const openAccountId = accountParam && accountParam.length <= 100 ? accountParam : undefined;
  const { changes, accounts, slice } = await listProfileChangesForStaff(user.id, requestedPage);
  return (
    <section className="page-stack">
      <PageHeader
        title="Profile updates"
        description="Recent changes attendees made to their saved profile, and corrections staff made. Name, phone and shirt size show their values, and so does a staff correction of address or emergency contact. Address and emergency contact changes the attendee made themselves are not listed. To correct an account that is not listed, find it by name or email; each search and each account you open is recorded in the audit log."
      />
      <ProfileUpdatesReview changes={changes} accounts={accounts} slice={slice} openAccountId={openAccountId} />
    </section>
  );
}

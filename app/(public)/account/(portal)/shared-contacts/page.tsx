import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AccountPageBanner } from "@/components/account-page-banner";
import { EmptyState } from "@/components/empty-state";
import { SharedContactsList } from "@/components/shared-contacts-list";
import { SHARED_CARD_RETENTION_TEXT } from "@/modules/attendee-event-retention/periods";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { listOwnShares } from "@/modules/exhibitor-leads/account-repository";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

export const metadata: Metadata = { title: "Shared contacts", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** What this person has shared with exhibitors, and the way to take it back (#87). Listed even after the tool is turned off. */
export default async function SharedContactsPage() {
  const { account } = await getCurrentAttendee();
  if (!account) redirect(await attendeeSignInRedirectPath());
  if (!mayUseSocialFeatures(account)) notFound();
  await requireAttendeeSignInStep();
  const shares = await listOwnShares(account);
  return (
    <>
      <AccountPageBanner title="Shared contacts" />
      <div className="account-page-body">
        <section className="public-manage-card">
          <h2>Exhibitors who can see your card</h2>
          <p>{SHARED_CARD_RETENTION_TEXT}</p>
          {shares.length === 0
            ? <EmptyState action={{ label: "Back to Overview", href: "/account" }} actionClass="secondary-button" announce={false} canCreate title="You aren't sharing your card with anyone">Scan an exhibitor&apos;s booth code at an event to share it.</EmptyState>
            : <SharedContactsList shares={shares} />}
        </section>
      </div>
    </>
  );
}

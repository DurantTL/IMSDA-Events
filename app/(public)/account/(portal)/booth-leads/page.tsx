import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AccountPageBanner } from "@/components/account-page-banner";
import { BoothLeadFollowUp } from "@/components/booth-lead-follow-up";
import { EmptyState } from "@/components/empty-state";
import styles from "@/components/exhibitor-leads.module.css";
import { ExportLink } from "@/components/export-link";
import { SHARED_CARD_RETENTION_TEXT } from "@/modules/attendee-event-retention/periods";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { listExhibitorLeads } from "@/modules/exhibitor-leads/account-repository";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

export const metadata: Metadata = { title: "Booth leads", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * An exhibitor contact's own leads (#87). What is listed comes only from the signed-in verified email: the address holds
 * no exhibitor or lead id, so there is nothing to change to see another exhibitor.
 */
export default async function BoothLeadsPage() {
  const { account } = await getCurrentAttendee();
  if (!account) redirect(await attendeeSignInRedirectPath());
  if (!mayUseSocialFeatures(account)) notFound();
  await requireAttendeeSignInStep();
  const exhibitors = await listExhibitorLeads(account);
  return (
    <>
      <AccountPageBanner title="Booth leads" />
      <div className="account-page-body">
        {exhibitors.length === 0 ? (
          <section className="public-manage-card">
            <EmptyState action={{ label: "Back to Overview", href: "/account" }} actionClass="secondary-button" announce={false} canCreate title="No booth is linked to this email">
              Ask the event team to add your account email to your exhibitor.
            </EmptyState>
          </section>
        ) : (
          <>
            <p>{SHARED_CARD_RETENTION_TEXT} Download anything you need before then.</p>
            <div className={styles.actions}>
              <ExportLink className="secondary-button" href="/api/attendee/booth-leads/export" />
            </div>
            {exhibitors.map((exhibitor) => (
              <section className="public-manage-card" key={exhibitor.id}>
                <h2 translate="no">{exhibitor.name}</h2>
                <p translate="no">{exhibitor.eventName}</p>
                {exhibitor.leads.length === 0 ? (
                  <EmptyState announce={false} title="No one has shared a card yet">Show your booth sign to visitors. Cards they choose to share appear here.</EmptyState>
                ) : (
                  <ul className={styles.list}>
                    {exhibitor.leads.map((lead) => (
                      <li className={styles.item} key={lead.leadId}>
                        <h3 translate="no">{lead.name}</h3>
                        <p translate="no">{[lead.email, lead.phone, lead.church].filter(Boolean).join(" · ")}</p>
                        <p>Shared {lead.sharedOn}</p>
                        <BoothLeadFollowUp leadId={lead.leadId} leadName={lead.name} note={lead.note} status={lead.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </>
        )}
      </div>
    </>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AccountPageBanner } from "@/components/account-page-banner";
import { EmptyState } from "@/components/empty-state";
import { LeaveNetworkingButton } from "@/components/networking-profile";
import styles from "@/components/networking.module.css";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { listNetworkingEvents } from "@/modules/networking/account-repository";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

export const metadata: Metadata = { title: "Networking", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** The events this person may use networking at, and leaving any they joined, even after it is turned off (#87). */
export default async function NetworkingEventsPage() {
  const { account } = await getCurrentAttendee();
  if (!account) redirect(await attendeeSignInRedirectPath());
  if (!mayUseSocialFeatures(account)) notFound();
  await requireAttendeeSignInStep();
  const events = await listNetworkingEvents(account);
  return (
    <>
      <AccountPageBanner title="Networking" />
      <div className="account-page-body">
        <section className="public-manage-card">
          <h2>Your events</h2>
          {events.length === 0
            ? <EmptyState action={{ label: "Back to Overview", href: "/account" }} actionClass="secondary-button" announce={false} canCreate title="No networking right now">It appears here when an event you registered for offers it to adults.</EmptyState>
            : (
              <ul className={styles.list}>
                {events.map((event) => (
                  <li className={styles.item} key={event.eventId}>
                    <h3>{event.eventName}</h3>
                    <p>{event.removed
                      ? "The event team removed your profile."
                      : event.open
                        ? event.joined ? "You've joined." : "You haven't joined."
                        : event.joined ? "Networking is closed. Leaving removes your profile." : "Networking is closed."}</p>
                    <div className={styles.actions}>
                      {event.canOpen && <Link className="secondary-button" href={`/account/networking/${encodeURIComponent(event.eventId)}`}>Open networking</Link>}
                    </div>
                    {event.joined && <LeaveNetworkingButton eventId={event.eventId} />}
                  </li>
                ))}
              </ul>
            )}
        </section>
      </div>
    </>
  );
}

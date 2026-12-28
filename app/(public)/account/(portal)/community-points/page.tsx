import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Award, Lock } from "lucide-react";
import { AccountPageBanner } from "@/components/account-page-banner";
import { CommunityBadgeSharing } from "@/components/community-badge-sharing";
import { EmptyState } from "@/components/empty-state";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { getBadgeSharing, getCommunityPoints } from "@/modules/community/points";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";
import styles from "./community-points.module.css";

export const metadata: Metadata = { title: "My community points", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const day = (value: Date) => formatInConferenceTime(value.toISOString(), { dateStyle: "long" });
const points = (count: number) => `${count} ${count === 1 ? "point" : "points"}`;

/** The signed-in adult's own community points and badges. Others see at most the badges, by choice; there is no ranking. */
export default async function CommunityPointsPage() {
  const { account, via } = await getCurrentAttendee();
  if (!account) redirect(await attendeeSignInRedirectPath());
  if (!mayUseSocialFeatures(account)) notFound();
  await requireAttendeeSignInStep();
  const summary = await getCommunityPoints(account.id);
  // Only the account's own session changes the choice; a failed lookup leaves it out.
  const sharing = via === "attendee" ? await getBadgeSharing(account.id).catch(() => null) : null;
  return (
    <>
      <AccountPageBanner title="My community points">
        <p>What you have done at events with a community. Your points and history are private.</p>
      </AccountPageBanner>
      <div className="account-page-body">
        <section className="public-manage-card" aria-labelledby="community-points-total">
          <h2 id="community-points-total">{points(summary.total)}</h2>
          <p>Each kind of thing counts once for each event.</p>
        </section>

        <section className="public-manage-card" aria-labelledby="community-points-badges">
          <h2 id="community-points-badges">Badges</h2>
          <ul className={styles.badges}>
            {summary.badges.map((badge) => (
              <li className={badge.earned ? styles.earned : styles.waiting} key={badge.key}>
                {badge.earned ? <Award size={22} aria-hidden="true" /> : <Lock size={22} aria-hidden="true" />}
                <span>
                  <strong>{badge.name}</strong>
                  <span>{badge.earned ? "Earned" : `Not yet. ${badge.how}`}</span>
                </span>
              </li>
            ))}
          </ul>
          {sharing !== null && <CommunityBadgeSharing showing={sharing} />}
        </section>

        <section className="public-manage-card" aria-labelledby="community-points-history">
          <h2 id="community-points-history">History</h2>
          {summary.events.length === 0
            ? <EmptyState action={{ label: "Back to my profile", href: "/account/profile" }} actionClass="secondary-button" announce={false} canCreate title="No points yet">Check in at an event with a community, or join its conversation, and it shows here.</EmptyState>
            : (
              <ul className={styles.events}>
                {summary.events.map((event) => (
                  <li key={event.id}>
                    <h3>{event.name}</h3>
                    <p className={styles.meta}>{`${day(event.startsAt)} · ${points(event.points)}`}</p>
                    <ul className={styles.entries}>
                      {event.entries.map((entry) => (
                        <li key={entry.kind}>
                          <span>{entry.label}</span>
                          <span className={styles.meta}>{`${day(entry.earnedAt)} · ${points(entry.points)}`}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
        </section>
      </div>
    </>
  );
}

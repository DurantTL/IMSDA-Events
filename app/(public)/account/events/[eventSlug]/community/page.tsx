import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, Eye } from "lucide-react";
import { AttendeeCommunityBoard } from "@/components/attendee-community-board";
import { BrandLink } from "@/components/brand-link";
import { EventAnnouncements } from "@/components/event-announcements";
import { getCurrentSession } from "@/modules/access/current-session";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { getAttendeeEventHub, getStaffEventHubPreview, type AttendeeEventHub } from "@/modules/attendee-accounts/event-hub-repository";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { parseCommunityTopic } from "@/modules/community/domain";
import { getAttendeeCommunity, getStaffCommunityPreview } from "@/modules/community/repository";
import { eventPhotosEventId } from "@/modules/event-photos/access";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";
import styles from "./community-page.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Event community",
  robots: { index: false, follow: false, nocache: true },
};

/** The event's attendee community (ADR 0004). Verified accounts with an active registration; never public. */
export default async function AttendeeCommunityPage({
  params,
  searchParams,
}: {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ preview?: string; topic?: string }>;
}) {
  const [{ eventSlug }, query, attendeeSession, staffSession] = await Promise.all([
    params,
    searchParams,
    getCurrentAttendee(),
    getCurrentSession(),
  ]);
  const topic = parseCommunityTopic(query.topic);
  const staffPreview = query.preview === "staff" && Boolean(staffSession.user);
  const eventPath = `/account/events/${encodeURIComponent(eventSlug)}`;
  let hub: AttendeeEventHub;
  let community: NonNullable<Awaited<ReturnType<typeof getAttendeeCommunity>>>;
  let photos = false;
  if (staffPreview && staffSession.user) {
    const preview = await getStaffEventHubPreview(staffSession.user, eventSlug);
    if (!preview) notFound();
    const view = await getStaffCommunityPreview(preview.eventId, topic);
    if (!view) notFound();
    hub = preview.hub;
    community = view;
  } else {
    if (!attendeeSession.account) redirect(await attendeeSignInRedirectPath());
    if (!mayUseSocialFeatures(attendeeSession.account)) notFound();
    // Same second-step gate as the rest of the portal (#568).
    await requireAttendeeSignInStep();
    const attendeeHub = await getAttendeeEventHub(attendeeSession.account.verifiedEmail, eventSlug);
    const view = attendeeHub ? await getAttendeeCommunity(attendeeSession.account, eventSlug, topic) : null;
    if (!attendeeHub || !view) notFound();
    hub = attendeeHub;
    community = view;
    photos = attendeeSession.via === "attendee" && Boolean(await eventPhotosEventId(hub.event.slug));
  }

  const rulesShown = community.settings.isEnabled && !community.closed;
  // On phones the side column sits under the feed, so what staff marked as pressing also goes above it.
  const published = hub.announcements.filter((announcement) => announcement.publishedAt);
  const pressing = published.filter((announcement) => announcement.pinnedAt || announcement.priority === "URGENT");

  return (
    <main className="public-registration-page attendee-event-hub">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <Link className={`text-button ${styles.back}`} href={staffPreview ? `${eventPath}?preview=staff` : eventPath}>
            <ArrowLeft size={15} aria-hidden="true" /> Back to the event page
          </Link>
        </div>
      </header>

      {staffPreview && (
        <section className="attendee-staff-preview-banner" role="status">
          <Eye size={20} aria-hidden="true" />
          <div>
            <strong>Staff preview of the attendee community</strong>
            <p>You can read what attendees see. Posting, reactions, reports and accepting the agreement are turned off.</p>
          </div>
        </section>
      )}

      <section className={styles.band}>
        <p className={styles.eyebrow}>Event community</p>
        <h1>{hub.event.name}</h1>
        <p className={styles.intro}>Private to people registered for this event.</p>
      </section>

      <AttendeeCommunityBoard
        community={community}
        initialTopic={topic}
        key={staffPreview ? topic ?? "all" : "attendee"}
        previewPath={staffPreview ? `${eventPath}/community?preview=staff` : undefined}
        lead={published.length > 0
          ? (
            <>
              {pressing.length > 0 && <section aria-label="Pinned and urgent announcements"><EventAnnouncements announcements={pressing} /></section>}
              {published.length > pressing.length && <a className="secondary-button" href="#community-announcements">{`All announcements (${published.length})`}</a>}
            </>
          )
          : undefined}
        side={(
          <>
            <section className={styles.sideCard} id="community-announcements">
              <h2>Announcements</h2>
              <EventAnnouncements announcements={hub.announcements} />
            </section>
            {rulesShown && (
              <section className={styles.sideCard}>
                <h2>Community rules</h2>
                <p className={styles.rules}>{community.settings.conductText}</p>
                <p className={styles.fine}>{`The community closes ${formatInConferenceTime(community.closesAt, { dateStyle: "long" })}. Posts are deleted ${community.settings.retentionDays} days after the event ends.`}</p>
              </section>
            )}
            {photos && (
              <section className={styles.sideCard}>
                <h2>Event photos</h2>
                <p className={styles.fine}>See and share photos with people registered for this event.</p>
                <Link className="secondary-button" href={`${eventPath}/photos`}>Open event photos</Link>
              </section>
            )}
          </>
        )}
      />
    </main>
  );
}

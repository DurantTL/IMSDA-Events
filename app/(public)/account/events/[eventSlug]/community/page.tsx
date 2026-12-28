import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, Eye } from "lucide-react";
import { AttendeeCommunityBoard } from "@/components/attendee-community-board";
import { BrandLink } from "@/components/brand-link";
import type { CommunityPhotos } from "@/components/community-event-photos";
import { CommunityWhoIsComing, type WhoIsComing } from "@/components/community-who-is-coming";
import { EventAnnouncements } from "@/components/event-announcements";
import { getCurrentSession } from "@/modules/access/current-session";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { getAttendeeEventHub, getStaffEventHubPreview, type AttendeeEventHub } from "@/modules/attendee-accounts/event-hub-repository";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { logError } from "@/lib/logger";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { parseCommunityTopic } from "@/modules/community/domain";
import { sharedBadges } from "@/modules/community/points";
import { getAttendeeCommunity, getStaffCommunityPreview, moderatedPhotoIds } from "@/modules/community/repository";
import { EVENT_PHOTO_RETENTION_DAYS, recentEventPhotos } from "@/modules/event-photos/domain";
import { getAttendeePhotoPage } from "@/modules/event-photos/repository";
import { loadNetworking, visibleProfileAccounts } from "@/modules/networking/account-repository";
import { sharedPhotoVersions } from "@/modules/profile-photos/shared-photos";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";
import styles from "./community-page.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Event community",
  robots: { index: false, follow: false, nocache: true },
};

/**
 * What the photos page would show this account (#314), or nothing when it would show no page. While the viewer cannot
 * read the feed, only the link to that page is passed on; a closed community takes no new shares.
 */
async function loadPhotos(account: Parameters<typeof getAttendeePhotoPage>[0], eventSlug: string, feedReadable: boolean, closed: boolean): Promise<CommunityPhotos | undefined> {
  try {
    const view = await getAttendeePhotoPage(account, eventSlug);
    if (!view) return undefined;
    return {
      eventId: view.event.id,
      href: `/account/events/${encodeURIComponent(eventSlug)}/photos`,
      helpEmail: view.helpEmail,
      canUpload: feedReadable && !closed && view.canUpload,
      // A photo whose post the event team hid or removed stays off the community, though not off the photos page.
      recent: feedReadable ? recentEventPhotos(view, await moderatedPhotoIds(view.event.id)) : [],
    };
  } catch (error) {
    logError("Could not load event photos for the community", error);
    return undefined;
  }
}

/** Adds the photo and badges of each listed person who chose to show them; anyone else keeps initials and no badges. */
async function withExtras(account: Parameters<typeof loadNetworking>[0], eventId: string, people: WhoIsComing["people"]) {
  const owners = await visibleProfileAccounts(account, eventId, people.map((person) => person.id));
  const [versions, badges] = await Promise.all([sharedPhotoVersions([...owners.values()]), sharedBadges([...owners.values()])]);
  return people.map((person) => {
    const owner = owners.get(person.id) ?? "";
    const version = versions.get(owner);
    return {
      ...person,
      badges: badges.get(owner),
      ...(version === undefined ? {} : { photo: `/api/attendee/events/${encodeURIComponent(eventId)}/community/people/${encodeURIComponent(person.id)}/photo?v=${version}` }),
    };
  });
}

/** The networking page's own people list (#87), only for someone who may take part there now. */
async function loadWhoIsComing(account: Parameters<typeof loadNetworking>[0], eventId: string): Promise<WhoIsComing | null> {
  try {
    const view = await loadNetworking(account, eventId);
    if (!view || !view.open || view.removed) return null;
    return {
      href: `/account/networking/${encodeURIComponent(eventId)}`,
      joined: Boolean(view.profile),
      total: view.profile ? view.people.total : 0,
      people: view.profile ? await withExtras(account, eventId, view.people.items.slice(0, 8)) : [],
    };
  } catch (error) {
    logError("Could not load networking people for the community", error);
    return null;
  }
}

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
  let photos: CommunityPhotos | undefined;
  let who: WhoIsComing | null = null;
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
    const account = attendeeSession.account;
    // Extras: a failure in either leaves it out and keeps the community up.
    [photos, who] = await Promise.all([
      attendeeSession.via === "attendee"
        ? loadPhotos(account, hub.event.slug, community.settings.isEnabled && !community.expired && community.participation.conductAccepted, community.closed)
        : undefined,
      loadWhoIsComing(account, community.eventId),
    ]);
  }

  const rulesShown = community.settings.isEnabled && !community.expired;
  const longDate = (value: string) => formatInConferenceTime(value, { dateStyle: "long" });
  const kept = community.settings.retentionDays === 365 ? "one year" : `${community.settings.retentionDays} days`;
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
        {!staffPreview && <p className={styles.points}><Link className="secondary-button" href="/account/community-points">My community points</Link></p>}
      </section>

      <AttendeeCommunityBoard
        community={community}
        initialTopic={topic}
        key={staffPreview ? topic ?? "all" : "attendee"}
        previewPath={staffPreview ? `${eventPath}/community?preview=staff` : undefined}
        photos={photos}
        lead={published.length > 0 || who
          ? (
            <>
              {pressing.length > 0 && <section aria-label="Pinned and urgent announcements"><EventAnnouncements announcements={pressing} /></section>}
              {who && <CommunityWhoIsComing compact who={who} />}
              {published.length > pressing.length && <a className="secondary-button" href="#community-announcements">{`All announcements (${published.length})`}</a>}
            </>
          )
          : undefined}
        side={(
          <>
            {who && <CommunityWhoIsComing who={who} />}
            <section className={styles.sideCard} id="community-announcements">
              <h2>Announcements</h2>
              <EventAnnouncements announcements={hub.announcements} />
            </section>
            {rulesShown && (
              <section className={styles.sideCard}>
                <h2>Community rules</h2>
                <p className={styles.rules}>{community.settings.conductText}</p>
                <p className={styles.fine}>{`${community.closed ? `The community closed ${longDate(community.closesAt)} and is read-only.` : `The community closes ${longDate(community.closesAt)} and is then read-only.`} Posts are kept ${kept} after the event ends, until ${longDate(community.deletesAt)}.${photos ? ` Photos are removed ${EVENT_PHOTO_RETENTION_DAYS} days after the event.` : ""}`}</p>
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

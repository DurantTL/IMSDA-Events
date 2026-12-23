import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  CircleHelp,
  Clock3,
  ExternalLink,
  Eye,
  ListChecks,
  MapPin,
  Megaphone,
  QrCode,
  UsersRound,
} from "lucide-react";
import { AttendeeCommunityBoard } from "@/components/attendee-community-board";
import { AttendeePassGrid } from "@/components/attendee-pass-grid";
import { BrandLink } from "@/components/brand-link";
import { PhotoPermissionPanel } from "@/components/photo-permission-panel";
import { eventPhotosEventId } from "@/modules/event-photos/access";
import { OnlineSessionsCard } from "@/components/online-sessions-card";
import { loadAttendeeOnlineViewSafely } from "@/modules/online-sessions/attendee-view";
import { getCurrentSession } from "@/modules/access/current-session";
import { attendeeSignInStepPending, requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { splitParagraphs } from "@/modules/communications/account-banner-domain";
import {
  getAttendeeEventHub,
  getEventHubTitleForViewer,
  getStaffEventHubPreview,
  type AttendeeEventHub,
} from "@/modules/attendee-accounts/event-hub-repository";
import { walletProvidersForRegistration } from "@/modules/wallet/issue";
import { resolveEventHubCopy } from "@/modules/attendee-accounts/event-hub-copy";
import {
  getAttendeeCommunity,
  getStaffCommunity,
} from "@/modules/community/repository";
import { hubNetworking } from "@/modules/networking/account-repository";
import { announcementBodyForDisplay } from "@/modules/communications/message-file-rules";
import { formatInConferenceTime, formatInTimeZone } from "@/modules/calendar/conference-format";
import { registrationStatusWordOrRaw } from "@/modules/registrations/status-words";
import { compactEventDateRange } from "@/modules/calendar/domain";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ preview?: string }>;
}): Promise<Metadata> {
  const [{ eventSlug }, query] = await Promise.all([params, searchParams]);
  // The custom title is the event's own setting (#104), shown only to a viewer the page itself would
  // serve: staff previewing an event they can access, or an attendee registered for a published event.
  // Anyone else, and any failed lookup, gets the default title.
  const hubTitle = await (async () => {
    const [attendeeSession, staffSession] = await Promise.all([getCurrentAttendee(), getCurrentSession()]);
    if (query.preview === "staff" && staffSession.user) {
      return getEventHubTitleForViewer({ eventSlug, staffUser: staffSession.user });
    }
    if (!attendeeSession.account || (await attendeeSignInStepPending())) return null;
    return getEventHubTitleForViewer({ eventSlug, attendeeEmail: attendeeSession.account.verifiedEmail });
  })().catch(() => null);
  return {
    title: resolveEventHubCopy({ hubTitle }).documentTitle,
    description: "Your event schedule, updates, resources, and assigned sessions.",
    robots: { index: false, follow: false, nocache: true },
  };
}

function eventDateLabel(
  startsAt: string,
  endsAt: string,
  timeZone: string,
) {
  return compactEventDateRange(new Date(startsAt), new Date(endsAt), timeZone);
}

function eventTimeLabel(
  startsAt: string,
  endsAt: string,
  timeZone: string,
) {
  const options = { weekday: "long", hour: "numeric", minute: "2-digit" } as const;
  return `${formatInTimeZone(startsAt, timeZone, options)} – ${formatInTimeZone(endsAt, timeZone, options)}`;
}

const paragraphs = splitParagraphs;

export default async function AttendeeEventHubPage({
  params,
  searchParams,
}: {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ preview?: string }>;
}) {
  const [{ eventSlug }, query, attendeeSession, staffSession] = await Promise.all([
    params,
    searchParams,
    getCurrentAttendee(),
    getCurrentSession(),
  ]);
  const staffPreview = query.preview === "staff" && Boolean(staffSession.user);
  let hub: AttendeeEventHub;
  let staffPreviewEventId: string | null = null;
  let attendeeCommunity: NonNullable<Awaited<ReturnType<typeof getAttendeeCommunity>>> | null = null;
  let networking: Awaited<ReturnType<typeof hubNetworking>> = null;
  let staffCommunity: NonNullable<Awaited<ReturnType<typeof getStaffCommunity>>> | null = null;
  // A youth account under 18 reads the announcements and schedule, with no community, networking or photos.
  const youthOnly = !staffPreview && Boolean(attendeeSession.account) && !mayUseSocialFeatures(attendeeSession.account!);
  if (staffPreview && staffSession.user) {
    const preview = await getStaffEventHubPreview(staffSession.user, eventSlug);
    if (!preview) notFound();
    hub = preview.hub;
    staffPreviewEventId = preview.eventId;
    staffCommunity = await getStaffCommunity(preview.eventId);
  } else {
    if (!attendeeSession.account) redirect(await attendeeSignInRedirectPath());
    // Same second-step gate as the rest of the portal (#568).
    await requireAttendeeSignInStep();
    const attendeeHub = await getAttendeeEventHub(
      attendeeSession.account.verifiedEmail,
      eventSlug,
    );
    if (!attendeeHub) notFound();
    hub = attendeeHub;
    attendeeCommunity = youthOnly ? null : await getAttendeeCommunity(attendeeSession.account, eventSlug);
    networking = youthOnly ? null : await hubNetworking(attendeeSession.account, eventSlug).catch(() => null);
  }
  // Event photos (#314): for the attendee's own session on a published event with the module on.
  const photosEventId = !staffPreview && !youthOnly && attendeeSession.via === "attendee" ? await eventPhotosEventId(hub.event.slug) : null;
  // Online sessions (#86). The staff preview shows the schedule with Join disabled.
  const onlineView = await loadAttendeeOnlineViewSafely({ eventSlug, staffPreview: Boolean(staffPreviewEventId) });
  const onlineRegistrationId = hub.registrations[0]?.id;
  const onlineDisabledReason = staffPreviewEventId
    ? "Staff preview: Join is turned off."
    : attendeeSession.via !== "attendee"
      ? "Switch to your attendee account to join."
      : undefined;
  const hubCopy = resolveEventHubCopy(hub.event);
  // Optional Apple and Google Wallet buttons (#267); every registration here belongs to this one event.
  const walletProviders = hub.registrations[0] ? await walletProvidersForRegistration(hub.registrations[0].id) : [];
  const textSections = hub.contentSections.filter((section) => section.kind === "RICH_TEXT");
  const resourceSections = hub.contentSections.filter((section) => section.kind === "RESOURCE_LINKS");
  const staffTimeline = staffCommunity
    ? [
        ...hub.announcements
          .filter((announcement) => announcement.publishedAt)
          .map((announcement) => ({ kind: "OFFICIAL" as const, occurredAt: announcement.publishedAt!, announcement })),
        ...(staffCommunity.settings.isEnabled
          ? staffCommunity.posts.map((post) => ({ kind: "COMMUNITY" as const, occurredAt: post.createdAt, post }))
          : []),
      ].sort((left, right) => {
        const leftPinned = left.kind === "OFFICIAL" && Boolean(left.announcement.pinnedAt);
        const rightPinned = right.kind === "OFFICIAL" && Boolean(right.announcement.pinnedAt);
        if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
        return right.occurredAt.localeCompare(left.occurredAt);
      })
    : [];

  return (
    <main className="public-registration-page attendee-event-hub">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <Link
            className="text-button"
            href={staffPreviewEventId
              ? `/overview?event=${encodeURIComponent(staffPreviewEventId)}`
              : staffSession.user
                ? "/overview"
                : "/account/registrations"}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            {staffPreviewEventId || staffSession.user
              ? "Back to staff workspace"
              : "All registrations"}
          </Link>
        </div>
      </header>

      {staffPreviewEventId && (
        <section className="attendee-staff-preview-banner" role="status">
          <Eye size={20} aria-hidden="true" />
          <div>
            <strong>Staff preview of the attendee experience</strong>
            <p>Published shared content is live below. Personal registrations, assignments, balances, and QR passes are intentionally hidden in preview mode.</p>
          </div>
        </section>
      )}

      <section className="public-registration-hero attendee-hub-hero">
        <div>
          <p className="public-registration-eyebrow">
            {staffPreviewEventId ? "Staff preview · Attendee experience" : hubCopy.eyebrow}
          </p>
          <h1>{hub.event.name}</h1>
          <p>{hubCopy.intro}</p>
        </div>
        <div className="public-registration-event-details">
          <span><CalendarDays size={17} aria-hidden="true" /> {eventDateLabel(hub.event.startsAt, hub.event.endsAt, hub.event.timezone)}</span>
          <span><Clock3 size={17} aria-hidden="true" /> {eventTimeLabel(hub.event.startsAt, hub.event.endsAt, hub.event.timezone)}</span>
          <span><MapPin size={17} aria-hidden="true" /> {hub.event.location ?? "Location details coming soon"}</span>
        </div>
      </section>

      <div className="attendee-hub-layout">
        <div className="attendee-hub-main">
          <section className="public-manage-card attendee-hub-registration-card">
            <div className="public-manage-card-heading">
              <p className="public-registration-eyebrow">Your party</p>
              <h2>Registration and arrival</h2>
            </div>
            {staffPreviewEventId ? (
              <div className="attendee-preview-private-placeholder">
                <Eye size={20} aria-hidden="true" />
                <div>
                  <strong>Personal registration details appear here for attendees.</strong>
                  <p>Confirmation, party names, check-in state, balances, and QR passes are hidden from this shared staff preview.</p>
                </div>
              </div>
            ) : hub.registrations.map((registration) => (
              <article key={registration.id}>
                <header>
                  <strong>Confirmation <span translate="no">{registration.confirmationCode}</span></strong>
                  <span>{registrationStatusWordOrRaw(registration.status)}</span>
                </header>
                <ul>
                  {registration.attendees.map((attendee) => (
                    <li key={attendee.id}>
                      <UsersRound size={16} aria-hidden="true" />
                      <span translate="no">{attendee.name}</span>
                      {attendee.checkedInAt
                        ? <small><CheckCircle2 size={14} aria-hidden="true" /> Checked in</small>
                        : <small><QrCode size={14} aria-hidden="true" /> Open the pass below at check-in</small>}
                    </li>
                  ))}
                </ul>
                <details className="attendee-hub-pass-details">
                  <summary><QrCode size={16} aria-hidden="true" /> Show attendee QR passes</summary>
                  <AttendeePassGrid
                    attendees={registration.attendees}
                    registrationId={registration.id}
                    via={attendeeSession.via}
                    walletProviders={walletProviders}
                  />
                </details>
              </article>
            ))}
          </section>

          {onlineView && (
            <OnlineSessionsCard
              disabledReason={onlineDisabledReason}
              endpointBase={`/api/attendee/registrations/${encodeURIComponent(onlineRegistrationId ?? "preview")}/online-sessions`}
              view={onlineView}
            />
          )}

          <section className="public-manage-card attendee-hub-assignments">
            <div className="public-manage-card-heading">
              <p className="public-registration-eyebrow">Personal schedule</p>
              <h2>Your assigned sessions</h2>
            </div>
            {staffPreviewEventId ? (
              <p className="public-manage-empty">Each attendee sees only her own published session assignments here. Staff preview does not impersonate a registration.</p>
            ) : hub.assignmentRuns.length > 0 ? (
              <div className="attendee-hub-assignment-list">
                {hub.assignmentRuns.map((run) => (
                  <article key={run.id}>
                    <header><ListChecks size={18} aria-hidden="true" /><strong>{run.fieldLabel}</strong></header>
                    {run.assignments.map((assignment) => (
                      <div key={assignment.attendeeId}>
                        <span>{assignment.attendeeName}</span>
                        <strong>{assignment.option ?? "Assignment pending"}</strong>
                        {assignment.preferenceRank && <small>Choice {assignment.preferenceRank}</small>}
                      </div>
                    ))}
                  </article>
                ))}
              </div>
            ) : (
              <p className="public-manage-empty">Session assignments will appear here after the event team publishes the reviewed assignment runs.</p>
            )}
          </section>

          {photosEventId && (
            <>
              <section className="public-manage-card">
                <div className="public-manage-card-heading">
                  <h2>Event photos</h2>
                  <p>See and share photos with people registered for this event.</p>
                </div>
                <Link className="secondary-button" href={`/account/events/${encodeURIComponent(hub.event.slug)}/photos`}>
                  Open event photos
                </Link>
              </section>
              <PhotoPermissionPanel endpoint={`/api/attendee/events/${encodeURIComponent(photosEventId)}/photo-permission`} />
            </>
          )}

          {networking && (
            <section className="public-manage-card">
              <div className="public-manage-card-heading">
                <p className="public-registration-eyebrow">Networking</p>
                <h2>Your meetings</h2>
              </div>
              {networking.meetings.length > 0 ? (
                <ul>
                  {networking.meetings.map((meeting) => (
                    <li key={meeting.id}><span translate="no">{meeting.withName}</span>: {meeting.when} · {meeting.spot}</li>
                  ))}
                </ul>
              ) : (
                <p className="public-manage-empty">{networking.joined ? "Accepted meetings appear here." : "Adults can join to find each other and ask to meet."}</p>
              )}
              <Link className="secondary-button" href={`/account/networking/${encodeURIComponent(networking.eventId)}`}>{networking.joined ? "Open networking" : "Join networking"}</Link>
            </section>
          )}

          {youthOnly && hub.announcements.length > 0 && (
            <section className="public-manage-card">
              <div className="public-manage-card-heading">
                <h2>Official updates</h2>
              </div>
              {hub.announcements.map((announcement) => (
                <article key={announcement.id}>
                  <h3>{announcement.title}</h3>
                  <p>{announcementBodyForDisplay(announcement.body)}</p>
                </article>
              ))}
            </section>
          )}

          {attendeeCommunity && (
            <AttendeeCommunityBoard
              community={attendeeCommunity}
              announcements={hub.announcements}
            />
          )}

          {staffCommunity && (
            <section className="public-manage-card attendee-community-board attendee-community-staff-preview">
              <div className="public-manage-card-heading">
                <UsersRound size={20} aria-hidden="true" />
                <div>
                  <p className="public-registration-eyebrow">Community preview</p>
                  <h2>{staffCommunity.eventName} Community</h2>
                </div>
              </div>
              <p>
                {staffCommunity.settings.isEnabled
                  ? "Attendee discussion is enabled. This preview shows shared posts without impersonating a registrant."
                  : "Attendee discussion is currently disabled."}
              </p>
              {staffTimeline.length > 0 ? (
                <div className="attendee-community-posts attendee-timeline-items">
                  {staffTimeline.map((item) => item.kind === "OFFICIAL" ? (
                    <article className={`attendee-timeline-official is-${item.announcement.priority.toLowerCase()}`} key={`announcement:${item.announcement.id}`}>
                      <header><div><Megaphone size={15} aria-hidden="true" /><strong>Official update</strong><small>{item.announcement.priority.toLowerCase()}</small></div><time dateTime={item.occurredAt}>{formatInConferenceTime(item.occurredAt, { dateStyle: "medium", timeStyle: "short" })}</time></header>
                      <h3>{item.announcement.title}</h3><p>{announcementBodyForDisplay(item.announcement.body)}</p>
                    </article>
                  ) : (
                    <article className={`attendee-community-post is-${item.post.status.toLowerCase()}`} key={`post:${item.post.id}`}>
                      <header><strong>{item.post.authorName}</strong><time dateTime={item.post.createdAt}>{formatInConferenceTime(item.post.createdAt, { dateStyle: "medium", timeStyle: "short" })}</time></header>
                      <p>{item.post.status === "PUBLISHED" ? item.post.body : "This post is not visible to attendees."}</p>
                      {item.post.replies.filter((reply) => reply.status === "PUBLISHED").map((reply) => (
                        <article className="community-staff-reply" key={reply.id}>
                          <strong>{reply.authorName}</strong><p>{reply.body}</p>
                        </article>
                      ))}
                    </article>
                  ))}
                </div>
              ) : (
                <p className="public-manage-empty">No shared timeline updates are visible.</p>
              )}
              <Link className="secondary-button" href={`/community?event=${encodeURIComponent(staffCommunity.eventId)}`}>
                Open moderation controls
              </Link>
            </section>
          )}

          {textSections.map((section) => (
            <section className="public-manage-card attendee-hub-content" key={section.id}>
              <div className="public-manage-card-heading"><h2>{section.title}</h2></div>
              {paragraphs(section.body).map((paragraph, index) => <p key={index}>{paragraph}</p>)}
            </section>
          ))}
        </div>

        <aside className="attendee-hub-side">
          {resourceSections.map((section) => (
            <section className="public-manage-card attendee-hub-resources" key={section.id}>
              <div className="public-manage-card-heading"><h2>{section.title}</h2></div>
              <ul>
                {section.links.map((link, index) => (
                  <li key={`${section.id}:${index}`}>
                    <a
                      href={link.assetId
                        ? `/api/public/events/${encodeURIComponent(hub.event.slug)}/assets/${encodeURIComponent(link.assetId)}`
                        : link.url ?? "#"}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span><strong>{link.label}</strong>{link.description && <small>{link.description}</small>}</span>
                      <ExternalLink size={15} aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ))}

          <section className="public-manage-help-card">
            <span><CircleHelp size={23} aria-hidden="true" /></span>
            <p className="public-registration-eyebrow">During the event</p>
            <h2>Need help?</h2>
            <p>{hub.event.supportContact ?? "Contact the event team at the registration desk."}</p>
          </section>
        </aside>
      </div>
    </main>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AccountPageBanner } from "@/components/account-page-banner";
import { EmptyState } from "@/components/empty-state";
import { ListPager } from "@/components/list-pager";
import { MeetingActions, MeetingRequestForm, SafetyActions } from "@/components/networking-actions";
import { LeaveNetworkingButton, NetworkingProfileForm } from "@/components/networking-profile";
import styles from "@/components/networking.module.css";
import { SearchAsYouTypeForm, SearchResultStatus } from "@/components/search-as-you-type";
import { parsePageParam } from "@/lib/pagination";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSignInStep } from "@/modules/attendee-accounts/portal-second-step";
import { attendeeSignInRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { loadNetworking, type MeetingView } from "@/modules/networking/account-repository";
import { meetingStatusLabels, meetingStatusTones, type MeetingStatus } from "@/modules/networking/domain";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

export const metadata: Metadata = { title: "Networking", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

function actionsFor(meeting: MeetingView): Array<"accept" | "decline" | "cancel"> {
  if (meeting.status === "ACCEPTED") return ["cancel"];
  if (meeting.status !== "PENDING") return [];
  return meeting.direction === "received" ? ["accept", "decline"] : ["cancel"];
}

const MeetingStatusChip = ({ status }: { status: MeetingStatus }) => <span className={`status-chip ${meetingStatusTones[status]}`}>{meetingStatusLabels[status]}</span>;

/** One event's networking (#87): your profile, your meetings and the other adults who joined. */
export default async function EventNetworkingPage({ params, searchParams }: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const [{ eventId }, query, { account }] = await Promise.all([params, searchParams, getCurrentAttendee()]);
  if (!account) redirect(await attendeeSignInRedirectPath());
  if (!mayUseSocialFeatures(account)) notFound();
  await requireAttendeeSignInStep();
  const q = (query.q ?? "").slice(0, 80);
  const view = await loadNetworking(account, eventId, { q, page: parsePageParam(query.page) });
  if (!view) notFound();
  const path = `/account/networking/${encodeURIComponent(eventId)}`;
  const pageHref = (page: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (page > 1) params.set("page", String(page));
    return params.size ? `${path}?${params}` : path;
  };

  // Meetings from before they left, were removed or could no longer take part: only reporting is left.
  const pastRows = ("past" in view && view.past) || [];
  const past = pastRows.length > 0 && (
    <section className="public-manage-card">
      <h2>Past meetings</h2>
      <ul className={styles.list}>
        {pastRows.map((meeting) => (
          <li className={styles.item} key={meeting.id}>
            <p>{meeting.when} · {meeting.spot}</p>
            <p><MeetingStatusChip status={meeting.status} /></p>
            <SafetyActions eventId={eventId} name="this person" reportOnly target={{ meetingId: meeting.id }} />
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <>
      <AccountPageBanner title="Networking" />
      <div className={`account-page-body ${styles.stack}`}>
        <p><Link className="secondary-button" href="/account/networking">All networking events</Link></p>
        {!view.open ? (
          <>
            <section className="public-manage-card">
              <h2>{view.eventName}</h2>
              <p>{view.removed
                ? "The event team removed your profile from networking. Ask them if you think that is a mistake."
                : view.hasProfile ? "Networking is closed for you at this event. You can still remove your profile." : "Networking is closed for you at this event."}</p>
              {view.hasProfile && <LeaveNetworkingButton eventId={eventId} />}
            </section>
            {past}
          </>
        ) : view.removed ? (
          <>
            <section className="public-manage-card">
              <h2>{view.eventName}</h2>
              <p>The event team removed your profile from networking. Ask them if you think that is a mistake.</p>
            </section>
            {past}
          </>
        ) : (
          <>
            {view.profile && (
              <>
                <section className="public-manage-card">
                  <h2>Your meetings</h2>
                  {view.meetings.length === 0
                    ? <p>No meeting requests yet. Find someone below to ask.</p>
                    : (
                      <ul className={styles.list}>
                        {view.meetings.map((meeting) => (
                          <li className={styles.item} key={meeting.id}>
                            <h3 translate="no">{meeting.withName ?? "Someone who is no longer available"}</h3>
                            <p>{meeting.when} · {meeting.spot}</p>
                            <p><MeetingStatusChip status={meeting.status} />{meeting.status === "PENDING" && <> {meeting.direction === "sent" ? "Waiting on them" : "Waiting on you"}</>}</p>
                            {meeting.withName && <MeetingActions actions={actionsFor(meeting)} eventId={eventId} meetingId={meeting.id} />}
                            <SafetyActions eventId={eventId} name={meeting.withName ?? "this person"} target={{ meetingId: meeting.id }} />
                          </li>
                        ))}
                      </ul>
                    )}
                </section>
                <section className="public-manage-card">
                  <h2>People at {view.eventName}</h2>
                  <SearchAsYouTypeForm action={path} className={styles.form}>
                    <label>
                      Search by name, interest or church
                      <input autoComplete="off" defaultValue={q} maxLength={80} name="q" type="search" />
                    </label>
                  </SearchAsYouTypeForm>
                  <SearchResultStatus message={`${view.people.total} ${view.people.total === 1 ? "person" : "people"}`} />
                  {view.people.total === 0
                    ? <EmptyState announce={false} title={q ? "Nobody matches that search" : "Nobody else has joined yet"}>{q ? "Try fewer words." : "Check again later."}</EmptyState>
                    : (
                      <ul className={styles.list}>
                        {view.people.items.map((person) => (
                          <li className={styles.item} key={person.id}>
                            <h3 translate="no">{person.displayName}</h3>
                            {person.headline && <p>{person.headline}</p>}
                            {person.interests && <p>Interests: {person.interests}</p>}
                            {person.church && <p>Church: {person.church}</p>}
                            <details className={styles.more}>
                              <summary>Ask to meet</summary>
                              {view.spots.length === 0
                                ? <p>The event team hasn&apos;t listed any meeting spots yet. Ask them to add one.</p>
                                : <MeetingRequestForm earliest={view.earliest} eventId={eventId} latest={view.latest} profileId={person.id} spots={view.spots} timeZone={view.timeZone} />}
                            </details>
                            <SafetyActions eventId={eventId} name={person.displayName} target={{ profileId: person.id }} />
                          </li>
                        ))}
                      </ul>
                    )}
                  <ListPager announce={false} hrefFor={pageHref} label="People pages" noun="people" nounOne="person" slice={view.people} />
                </section>
              </>
            )}
            <section className="public-manage-card">
              <h2>{view.profile ? "Your profile" : `Join networking at ${view.eventName}`}</h2>
              {!view.profile && <p>Join to see other adults who joined and ask to meet. You can leave at any time.</p>}
              {/* Remounted on joining or leaving, so the boxes never keep the old profile. */}
              <NetworkingProfileForm eventId={eventId} key={view.profile ? "joined" : "new"} profile={view.profile} />
              {view.profile && <LeaveNetworkingButton eventId={eventId} />}
            </section>
            {past}
          </>
        )}
      </div>
    </>
  );
}

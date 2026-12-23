import type { Metadata } from "next";
import { CLUB_KIND_NOT_OFFERED_MESSAGE, clubMayUseEvent } from "@/modules/club-registrations/event-gate";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { getPrisma } from "@/lib/prisma";
import { CLUB_REGISTRATION_NOT_A_DIRECTOR_MESSAGE } from "@/modules/club-registrations/entry-path";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInRedirectPath, twoStepRedirectPath } from "@/modules/attendee-accounts/return-redirect";
import { accountNeedsSecondStep } from "@/modules/attendee-accounts/sign-in-gate";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import { currentStaffActingContext } from "@/modules/organizations/staff-act-as";
import { clubCapabilities, clubDirectorRoleLabels } from "@/modules/organizations/director-grants-domain";
import { AccountPageBanner } from "@/components/account-page-banner";
import { PortalSectionHeading } from "@/components/portal-section-heading";

export const metadata: Metadata = {
  title: "Register your club",
  robots: { index: false, follow: false, nocache: true },
};
export const dynamic = "force-dynamic";

/**
 * The club door from a public event page (#720). The portal layout above
 * already sends a signed-out visitor to sign-in and back here. A signed-in
 * visitor with exactly one club that may register goes straight to that club's
 * registration for the event; with several they choose; with none they are
 * told plainly why they cannot continue.
 */
export default async function ClubRegistrationEntryPage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  // This page checks sign-in and the second step itself; it does not rely on the layout,
  // and does so before any event lookup. Staff acting as a club director skip the attendee checks.
  const acting = await currentStaffActingContext();
  const actingDirector = acting?.role === "CLUB_DIRECTOR";
  const { account, via, sessionId } = await getCurrentAttendee();
  if (!account && !actingDirector) redirect(await attendeeSignInRedirectPath());
  if (account && !actingDirector && via === "attendee" && sessionId && (await accountNeedsSecondStep(account.id, sessionId)) !== "OK") {
    redirect(await twoStepRedirectPath());
  }

  const event = await getPrisma().event.findFirst({
    where: { slug: eventSlug, isPublished: true, archivedAt: null, audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE" },
    select: { id: true, name: true, slug: true, clubKinds: true },
  });
  if (!event) notFound();

  if (acting && actingDirector) {
    redirect(`/account/clubs/${acting.organizationId}/events/${event.id}`);
  }
  if (!account) redirect(await attendeeSignInRedirectPath());

  const directed = (await listDirectedClubs(account.id)).filter((club) => clubCapabilities(club.role).registerForEvents);
  // A visiting guest club (#835) may register only for its own event: leave out one that belongs to another event.
  const guestEvents = new Map(
    (await getPrisma().organization.findMany({
      where: { id: { in: directed.map((club) => club.organizationId) }, guestEventId: { not: null } },
      select: { id: true, guestEventId: true },
    })).map((row) => [row.id, row.guestEventId]),
  );
  const guestAllowed = directed.filter((club) => {
    const guestEventId = guestEvents.get(club.organizationId);
    return !guestEventId || guestEventId === event.id;
  });
  // Nor a club of the kind this event is not for (#1517), unless it already registered.
  const usable = await Promise.all(guestAllowed.map((club) => (
    event.clubKinds?.length === 1 ? clubMayUseEvent(club.organizationId, event.id) : true
  )));
  const clubs = guestAllowed.filter((_, index) => usable[index]);
  if (clubs.length === 1) {
    redirect(`/account/clubs/${clubs[0]!.organizationId}/events/${event.id}`);
  }

  return (
    <>
    <AccountPageBanner title={event.name} context="Register your club" />
    <div className="account-page-body">
    <section className="public-manage-card" aria-labelledby="club-entry-heading">
      <PortalSectionHeading eyebrow="Your clubs" id="club-entry-heading" title={clubs.length === 0 ? "No club to register" : "Choose your club"} />
      {clubs.length === 0 ? (
        <>
          <p className="public-manage-empty">{guestAllowed.length > 0 ? CLUB_KIND_NOT_OFFERED_MESSAGE : CLUB_REGISTRATION_NOT_A_DIRECTOR_MESSAGE}</p>
          <p className="field-help">
            If you direct a club and expected to see it, contact the conference office. Not part of a club?{" "}
            <Link href={`/events/${encodeURIComponent(event.slug)}`}>Back to the event page</Link>.
          </p>
        </>
      ) : (
        <>
          <p className="field-help">Choose the club you are registering.</p>
          <ul className="public-manage-club-list">
            {clubs.map((club) => (
              <li key={club.organizationId}>
                <span>
                  <strong translate="no">{club.name}</strong>
                  <small>{clubDirectorRoleLabels[club.role]}</small>
                </span>
                <Link className="primary-button club-event-action" href={`/account/clubs/${club.organizationId}/events/${event.id}`}>
                  Register <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
    </div>
    </>
  );
}

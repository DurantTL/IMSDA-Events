import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ParentInvitationPanel } from "@/components/parent-invitation-panel";
import { ParentSignupQueue } from "@/components/parent-signup-queue";
import { clubMayUseEvent } from "@/modules/club-registrations/event-gate";
import { ClubRegistrationError } from "@/modules/club-registrations/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { getInvitationPanel } from "@/modules/parent-signups/invitations";
import { getDirectorQueue } from "@/modules/parent-signups/review";

export const metadata: Metadata = { title: "Parent sign-ups" };
export const dynamic = "force-dynamic";

/** The director's queue of parent sign-ups for one event (#485). Director only. */
export default async function ParentSignupQueuePage({ params }: { params: Promise<{ organizationId: string; eventId: string }> }) {
  const { organizationId, eventId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (access.club.role !== "DIRECTOR" || !(await clubMayUseEvent(organizationId, eventId))) notFound();
  const queue = await getDirectorQueue(organizationId, eventId).catch((error: unknown) => {
    if (error instanceof ClubRegistrationError) notFound();
    throw error;
  });
  const invitations = await getInvitationPanel(organizationId, eventId);

  return (
    <section className="public-manage-card">
      <BackLink href={`/account/clubs/${organizationId}/events/${eventId}`}>Back to the event</BackLink>
      <h2>Parent sign-ups</h2>
      <p className="field-help">Approving adds the child to your roster and to this event&apos;s registration.</p>
      <ParentSignupQueue eventId={eventId} items={queue.items} mode="director" multipleTeams={queue.multipleTeams} organizationId={organizationId} signupOn={invitations.enabled} teams={queue.teams} />
      <ParentInvitationPanel eventId={eventId} organizationId={organizationId} panel={invitations} />
    </section>
  );
}

import type { Metadata } from "next";
import { ShieldCheck } from "lucide-react";
import { AccessRestricted } from "@/components/access-restricted";
import { PendingTeamsReview } from "@/components/pending-teams-review";
import { listClubSponsorChoices } from "@/modules/organizations/repository";
import { resolveEventContext } from "@/modules/events/selection";
import { getPendingListContext, listAttachableClubs, listPendingTeams, resolvedTeamCounts } from "@/modules/general-link-registrations/repository";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Teams waiting for a club" };

export default async function PendingTeamsPage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event: requested } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  if (!permissions.includes("MANAGE_REGISTRATION")) {
    return (
      <>
        <PageHeader title="Teams waiting for a club" />
        <AccessRestricted
        title="Teams waiting for a club are restricted"
        detail="Only event administrators and registration managers can confirm which club a team belongs to."
        whoToAsk="your event administrator"
      />
      </>
    );
  }
  // Adding a club to the directory is the directory's own rule: system administrators (#1031).
  const canAddClub = user.globalRole === "SYSTEM_ADMIN";
  const list = await getPendingListContext(event.id);
  const [teams, clubs, counts, sponsors] = await Promise.all([
    listPendingTeams(event.id),
    listAttachableClubs(event.id, list.clubKinds),
    resolvedTeamCounts(event.id),
    canAddClub ? listClubSponsorChoices() : Promise.resolve([]),
  ]);

  return (
    <section className="page-stack">
      <PageHeader
        title="Teams waiting for a club"
        description={<>{list.teams ? "Teams that registered" : "Clubs that signed up"} through the general link for {event.name} but whose director&rsquo;s email did not match the club they picked.</>}
      />
      <p className="quiet-copy">
        {list.teams ? (
          <>
            Check the members and contact, then confirm the club, choose another, add a club that is not in the directory, or reject the team. Until then a team is in no registration, invoice or check-in list. Handle these names as you would a club roster; a
            team nobody resolves has its names removed 30 days after the event ends.
          </>
        ) : (
          <>
            Check the people and contact, then confirm the club, choose another, add a club that is not in the directory, or reject the sign-up. Until then it is in no registration, invoice or check-in list. Handle these names as you would a club roster; a
            sign-up nobody resolves has its names removed 30 days after the event ends.
          </>
        )}
      </p>
      <p className="quiet-copy">{counts.attached} attached through the link · {counts.rejected} rejected</p>
      {teams.length === 0 ? (
        <EmptyState className="panel empty-state" hint={list.teams ? "Nothing to do here. Teams that register through the link without a club will be listed for you to attach." : "Nothing to do here. Sign-ups through the link that need a club will be listed for you to attach."} icon={<ShieldCheck aria-hidden="true" size={24} />} title="Nothing waiting">{list.teams ? "Every team registered through the link is attached to a club." : "Every sign-up through the link is attached to a club."}</EmptyState>
      ) : (
        <PendingTeamsReview canAddClub={canAddClub} chooseClubKind={!list.teams && list.clubKinds.length !== 1} usesTeams={list.teams} clubs={clubs} eventId={event.id} sponsors={sponsors} teams={teams} timeZone={event.timezone} />
      )}
    </section>
  );
}

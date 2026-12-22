import type { Metadata } from "next";
import { AccessRestricted } from "@/components/access-restricted";
import { HonorsViewsStrip } from "@/components/honors-views-strip";
import { HonorsInstructorsWorkspace } from "@/components/honors-instructors-workspace";
import { staffPageTitles } from "@/components/staff-navigation";
import { moduleState } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";
import { listHonorInstructors } from "@/modules/honors/instructor-repository";
import { isAccountEmailConfigured } from "@/modules/communications/account-email";

export const metadata: Metadata = {
  title: staffPageTitles.honorsInstructors,
  robots: { index: false, follow: false, nocache: true },
};

export default async function HonorInstructorsPage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event: requested } = await searchParams;
  const { event, permissions } = await resolveEventContext(requested);
  // The Honors pages strip follows the event's Honors module, never how many classes it has so far: an event without
  // Honors (a Leadership Weekend with training tracks) has no honor pages to move between.
  const honors = (await moduleState(event.id)).effective.has("honors");
  const strip = honors ? <HonorsViewsStrip current="instructors" eventId={event.id} permissions={permissions} /> : null;
  if (!permissions.includes("CONFIGURE_EVENT")) {
    return (
      <>
        {strip}
        <AccessRestricted title="Instructors are restricted" detail="Event administrators choose who teaches each class or training track." whoToAsk="your event administrator" />
      </>
    );
  }
  const { instructors, classes, tracks } = await listHonorInstructors(event.id);
  return (
    <>
      {strip}
      <HonorsInstructorsWorkspace
        honors={honors}
        tracks={tracks}
        classes={classes}
        emailConfigured={isAccountEmailConfigured()}
        eventId={event.id}
        initialInstructors={instructors}
      />
    </>
  );
}

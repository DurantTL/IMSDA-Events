import type { Metadata } from "next";
import { AccessRestricted } from "@/components/access-restricted";
import { HonorsViewsStrip } from "@/components/honors-views-strip";
import { HonorsSetupWorkspace } from "@/components/honors-setup-workspace";
import { HonorWaitlistSettings } from "@/components/honor-waitlist-settings";
import { HonorWatchPanel } from "@/components/honor-watch-panel";
import { resolveEventContext } from "@/modules/events/selection";
import { getEventHonorSetup, listHonors } from "@/modules/honors/repository";
import { getHonorWaitlistOfferHours } from "@/modules/honors/waitlist-repository";
import { getHonorWatchPanel } from "@/modules/honors/watch-repository";
import { staffPageTitles } from "@/components/staff-navigation";

export const metadata: Metadata = { title: staffPageTitles.honors };

export default async function HonorsSetupPage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event: requested } = await searchParams;
  const { event, events, permissions } = await resolveEventContext(requested);
  if (!permissions.includes("CONFIGURE_EVENT")) {
    return (
      <>
        <HonorsViewsStrip current="classes" eventId={event.id} permissions={permissions} />
        <AccessRestricted title="Honors setup is restricted" detail="Event administrators set up the sessions and honor classes each Honors Weekend site offers." whoToAsk="your event administrator" />
      </>
    );
  }
  const [setup, honors, offerHours, watches] = await Promise.all([getEventHonorSetup(event.id), listHonors(), getHonorWaitlistOfferHours(event.id), getHonorWatchPanel(event.id)]);
  const watchedHonorIds = new Set(watches.watches.flatMap((watch) => watch.honorIds));
  return (
    <>
      <HonorsViewsStrip current="classes" eventId={event.id} permissions={permissions} />
      <HonorsSetupWorkspace
        catalog={honors.filter((honor) => honor.isActive).map(({ id, code, name, catalogNumber, approvalAuthority }) => ({ id, code, name, catalogNumber, approvalAuthority }))}
        eventId={event.id}
        eventName={event.name}
        initialSetup={setup}
        otherEvents={events.filter((candidate) => candidate.id !== event.id).map(({ id, name }) => ({ id, name }))}
      />
      <HonorWaitlistSettings eventId={event.id} initialHours={offerHours} />
      <HonorWatchPanel catalog={honors.filter((honor) => honor.isActive || watchedHonorIds.has(honor.id)).map(({ id, code, name }) => ({ id, code, name }))} eventId={event.id} initial={watches} key={event.id} />
    </>
  );
}

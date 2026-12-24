import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { StepPage } from "@/components/page-templates/step-page";
import { CopyFromPastEvent } from "@/components/copy-from-past-event";
import { EventStartChoices } from "@/components/event-start-choices";
import { getCurrentSession } from "@/modules/access/current-session";
import { canCreateEvents } from "@/modules/events/authorization";
import { listEventsForUser } from "@/modules/events/repository";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";

export const metadata: Metadata = { title: "Copy from a past event", robots: { index: false, follow: false } };

export default async function CopyFromPastEventPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await canCreateEvents(user))) redirect("/no-access?from=event-setup");

  // Newest first: the year you are most likely to copy is the last one.
  const events = (await listEventsForUser(user.id, true, { archived: "include" })).filter((event) => !event.isBillingContainer).reverse();
  const sources = events.map((event) => ({
    id: event.id,
    name: event.archivedAt ? `${event.name} (archived)` : event.name,
    startsOn: calendarDateInEventTimeZone(event.startsAt, event.timezone),
    endsOn: calendarDateInEventTimeZone(event.endsAt, event.timezone),
    isPublished: event.isPublished,
  }));

  return (
    // The copy flow keeps its own steps (choose, preview, created) in the client component, which draws the step line.
    <StepPage header={{ title: "Copy from a past event", description: "Start from a past event's settings and forms." }}>
      <CopyFromPastEvent sources={sources} intro={<EventStartChoices current="copy" />} />
    </StepPage>
  );
}

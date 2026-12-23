import "server-only";

import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { eventSiteLabelFromHost, mainSiteOrigin } from "@/modules/events/event-site-host";
import { findEventBySiteAddress } from "@/modules/events/event-site-repository";
import { getPublicEventLanding } from "@/modules/events/public-repository";

/**
 * The event an event website address shows. The request must have come in on that address. An unknown address or an
 * event that is not public goes to the main site; a website that is off goes to the event's page there.
 */
export async function loadEventSite(address: string) {
  if (eventSiteLabelFromHost((await headers()).get("host")) !== address) notFound();
  const main = mainSiteOrigin();
  const event = await findEventBySiteAddress(address);
  if (!event?.isPublic) redirect(`${main}/`);
  const landing = event.websiteOn ? await getPublicEventLanding(event.slug) : null;
  if (!landing?.website?.isEnabled) redirect(`${main}/events/${encodeURIComponent(event.slug)}`);
  return { landing, main };
}

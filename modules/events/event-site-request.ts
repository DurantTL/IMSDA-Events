import { headers } from "next/headers";
import { eventSiteBaseDomain, eventSiteLabelFromHost } from "@/modules/events/event-site-host";

/** Whether the page being drawn was asked for on an event website's own address (#2330). */
export async function isEventSiteRequest() {
  if (!eventSiteBaseDomain()) return false;
  return eventSiteLabelFromHost((await headers()).get("host")) !== null;
}

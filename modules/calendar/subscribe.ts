/**
 * "Add this calendar to yours" links (#444), all built from the site's
 * canonical URL (`APP_BASE_URL`) so no host is hardcoded. The feed stays at
 * `/calendar/feed.ics` for existing subscribers.
 */

import { getServerEnv } from "@/lib/env";
import { calendarFeedName } from "@/modules/calendar/domain";
import type { Branding } from "@/modules/system-admin/branding-domain";

export const calendarFeedPath = "/calendar/feed.ics";

/** The canonical site origin, without a trailing slash. */
export function siteBaseUrl() {
  return getServerEnv().APP_BASE_URL.replace(/\/+$/, "");
}

export type CalendarSubscribeLinks = {
  /** The https feed, for the plain link and the copy button. */
  feedUrl: string;
  /** The same feed with the webcal scheme, which opens the default calendar app. */
  webcalUrl: string;
  google: string;
  outlook: string;
  outlookWork: string;
  apple: string;
};

export function buildSubscribeLinks(baseUrl: string, branding: Pick<Branding, "calendarLabel">): CalendarSubscribeLinks {
  const feedUrl = `${baseUrl.replace(/\/+$/, "")}${calendarFeedPath}`;
  const webcalUrl = feedUrl.replace(/^https?:/i, "webcal:");
  const name = encodeURIComponent(calendarFeedName(branding));
  const addFromWeb = `url=${encodeURIComponent(feedUrl)}&name=${name}`;
  return {
    feedUrl,
    webcalUrl,
    google: `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcalUrl)}`,
    outlook: `https://outlook.live.com/calendar/0/addfromweb?${addFromWeb}`,
    outlookWork: `https://outlook.office.com/calendar/0/addfromweb?${addFromWeb}`,
    apple: webcalUrl,
  };
}

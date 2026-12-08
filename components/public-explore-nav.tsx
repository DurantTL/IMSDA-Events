import type { SharedTopBarLink } from "@/components/shared-top-bar";

export type PublicExploreCurrent = "home" | "events" | "calendar" | "clubs";

/**
 * The public tabs in the shared top bar (#1561): Events, Calendar, Club ministry. Home is the logo, which links to `/` on
 * these pages. `current` marks the page being viewed; `currentKind` is "location" for a page inside that section.
 * Home has no tab, so on the home page the logo link carries the aria-current mark instead (see `PublicSiteBar`).
 */
export function publicExploreLinks(current?: PublicExploreCurrent, currentKind: "page" | "location" = "page"): SharedTopBarLink[] {
  const mark = (key: PublicExploreCurrent) => (current === key ? { current: currentKind } : {});
  return [
    { label: "Events", href: "/events", ...mark("events") },
    // A plain anchor: /calendar has its own Content-Security-Policy, which a client-side navigation would not pick up (#1212).
    { label: "Calendar", href: "/calendar", plain: true, ...mark("calendar") },
    { label: "Club ministry", href: "/clubs", plain: true, ...mark("clubs") },
  ];
}

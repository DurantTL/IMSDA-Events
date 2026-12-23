import { publicTopBarSlots } from "@/components/public-site-bar";
import { EventWebsiteHeaderBar } from "@/components/event-website-header-bar";
import type { EventWebsiteLink } from "@/modules/events/website";

/**
 * The event's own header on its public page (#2288), in place of the site header: the event logo from the published
 * registration look and the event name, the staff menu, Help, Sign in or My account, and Register when registration can
 * be used. The row never wraps: menu links that do not fit move into "More" (#2322).
 */
export function EventWebsiteHeader({ eventName, logo, menu, register = null, homeHref = "#main-content" }: {
  eventName: string;
  logo: { src: string; alt: string } | undefined;
  menu: EventWebsiteLink[];
  register?: { label: string; href: string } | null;
  /** Where the logo leads: the top of this page, or the event page from an extra page (#2312). */
  homeHref?: string;
}) {
  const { help, account } = publicTopBarSlots();
  return (
    <EventWebsiteHeaderBar
      account={account}
      eventName={eventName}
      help={help}
      homeHref={homeHref}
      links={menu}
      logo={logo}
      register={register}
    />
  );
}

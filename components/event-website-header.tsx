import Link from "next/link";
import { LogIn } from "lucide-react";
import { PublicBarHelp } from "@/components/public-bar-help";
import { PUBLIC_SIGN_IN_HREF } from "@/components/public-header-links";
import { publicTopBarSlots } from "@/components/public-site-bar";
import { mainSiteHref } from "@/modules/events/event-site-links";
import { EventWebsiteHeaderBar } from "@/components/event-website-header-bar";
import type { EventWebsiteLink } from "@/modules/events/website";

/**
 * The event's own header on its public page (#2288), in place of the site header: the event logo from the published
 * registration look and the event name, the staff menu, Help, Sign in or My account, and Register when registration can
 * be used. The row never wraps: menu links that do not fit move into "More" (#2322).
 */
export function EventWebsiteHeader({ eventName, logo, menu, register = null, homeHref = "#main-content", mainOrigin }: {
  eventName: string;
  logo: { src: string; alt: string } | undefined;
  menu: EventWebsiteLink[];
  register?: { label: string; href: string } | null;
  /** Where the logo leads: the top of this page, or the event page from an extra page (#2312). */
  homeHref?: string;
  /** Set on the event website's own address (#2330), which signs nobody in: a plain link to the main site's sign-in. */
  mainOrigin?: string;
}) {
  const { help, account } = mainOrigin
    ? {
        help: <PublicBarHelp mainSiteHref={mainSiteHref("/", mainOrigin)} />,
        account: (
          <Link className="text-button" href={mainSiteHref(PUBLIC_SIGN_IN_HREF, mainOrigin)}>
            <LogIn size={16} aria-hidden="true" /> <span>Sign in</span>
          </Link>
        ),
      }
    : publicTopBarSlots();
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

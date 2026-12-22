import { publicTopBarSlots } from "@/components/public-site-bar";
import { SharedTopBar } from "@/components/shared-top-bar";
import type { EventWebsiteLink } from "@/modules/events/website";
import styles from "@/components/event-website-header.module.css";

/**
 * The event's own header on its public page (#2288), in place of the site header: the event logo from the published
 * registration look (else the event name), the staff menu, Help, and Sign in or My account.
 */
export function EventWebsiteHeader({ eventName, logo, menu, homeHref = "#main-content" }: {
  eventName: string;
  logo: { src: string; alt: string } | undefined;
  menu: EventWebsiteLink[];
  /** Where the logo leads: the top of this page, or the event page from an extra page (#2312). */
  homeHref?: string;
}) {
  const { help, account } = publicTopBarSlots();
  return (
    <SharedTopBar
      account={account}
      brand={(
        <a className={styles.brand} href={homeHref}>
          {logo
            // eslint-disable-next-line @next/next/no-img-element -- the event's own upload, served by the asset route
            ? <img className={styles.logo} src={logo.src} alt={`${eventName}: ${logo.alt}`} />
            : <span className={styles.name}>{eventName}</span>}
        </a>
      )}
      help={help}
      links={menu.map((item) => ({ label: item.label, href: item.href, external: item.external, plain: true, current: item.current }))}
      navLabel="Event menu"
      wrap
    />
  );
}

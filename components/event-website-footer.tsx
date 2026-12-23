import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { EventWebsiteMenuAnchor } from "@/components/event-website-header-bar";
import { HubLink } from "@/components/site-notices-view";
import { mainSiteHref } from "@/modules/events/event-site-links";
import styles from "@/components/event-website-footer.module.css";
import type { PublicEventLanding } from "@/modules/events/public-repository";
import type { EventWebsiteLink } from "@/modules/events/website";
import { splitVerse } from "@/modules/site-content/hub-content-domain";
import type { getPublishedHubContent } from "@/modules/site-content/hub-content";

/** The event website's footer (#2322): the event, its menu, how to get in touch, all events and the site's footer text. */
export function EventWebsiteFooter({ event, detailsUrl, links, register, contact, hubContent, mainOrigin }: {
  event: PublicEventLanding["event"];
  detailsUrl: string | null;
  links: EventWebsiteLink[];
  register: { label: string; href: string } | null;
  contact: { href: string; label: string } | null;
  hubContent: Awaited<ReturnType<typeof getPublishedHubContent>>;
  mainOrigin?: string;
}) {
  const verse = hubContent.footer.verse ? splitVerse(hubContent.footer.verse) : null;
  const menu: EventWebsiteLink[] = register ? [...links, { ...register, external: false }] : links;
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.columns}>
          <div>
            <p className={styles.name}>{event.name}</p>
            <p>{event.dateLabel}</p>
            {event.location && <p>{event.location}</p>}
          </div>
          {menu.length > 0 && (
            <nav aria-label="Event footer menu">
              <p className={styles.heading}>This event</p>
              <ul>{menu.map((link, index) => <li key={`${index}-${link.href}`}><EventWebsiteMenuAnchor link={link} /></li>)}</ul>
            </nav>
          )}
          <div>
            <p className={styles.heading}>Contact</p>
            <ul>
              {event.supportContact && <li><span className={styles.support}>{event.supportContact}</span></li>}
              {contact && <li><a href={contact.href}>{contact.label} <ExternalLink aria-hidden="true" size={14} /></a></li>}
              {detailsUrl && <li><a href={detailsUrl}>Full event details <ExternalLink aria-hidden="true" size={14} /></a></li>}
              <li><Link href={mainSiteHref("/events", mainOrigin)}>Browse all events</Link></li>
            </ul>
          </div>
        </div>
        {(hubContent.footer.links.length > 0 || hubContent.footer.contactLines.length > 0 || verse) && (
          <div className={styles.fine}>
            {hubContent.footer.links.length > 0 && (
              <nav aria-label="Footer links" className={styles.fineLinks}>
                <ul>{hubContent.footer.links.map((link, index) => <li key={`${link.href}-${index}`}><HubLink href={link.href}>{link.label}</HubLink></li>)}</ul>
              </nav>
            )}
            {hubContent.footer.contactLines.map((line, index) => <p key={`${index}-${line}`}>{line}</p>)}
            {verse && <p>{verse.text}{verse.cite && <> <cite>{verse.cite}</cite></>}</p>}
          </div>
        )}
      </div>
    </footer>
  );
}

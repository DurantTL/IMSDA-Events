import Link from "next/link";
import { AlertTriangle, Info, Siren } from "lucide-react";
import { isCalendarPagePath } from "@/modules/calendar/calendar-href";
import { linkText, noticeLevelLabels, type HubNotice } from "@/modules/site-content/hub-content-domain";
import styles from "@/components/site-notices-view.module.css";

const icons = { INFO: Info, URGENT: AlertTriangle, EMERGENCY: Siren } as const;

/**
 * A staff-written link: a path on this site goes through next/link, an https address is a plain link. A link into the
 * calendar is a plain link too, so the calendar loads with its own Content-Security-Policy (map tiles, #1212). So is a
 * link to Find a club, which loads with its own Permissions-Policy so Near me can ask for location (#2056); the browser
 * keeps the policy of the page it fully loaded, so an in-page move from another page would leave Near me blocked.
 */
export function isFullLoadPagePath(href: string) {
  return isCalendarPagePath(href) || /^\/clubs\/?(?:[?#]|$)/.test(href);
}

export function HubLink({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  return href.startsWith("/") && !isFullLoadPagePath(href) ? <Link className={className} href={href}>{children}</Link> : <a className={className} href={href}>{children}</a>;
}

/** The notices as drawn: pure, so the preview and the tests render exactly what the pages do. Nothing when there are none. */
export function SiteNoticesView({ notices }: { notices: readonly HubNotice[] }) {
  if (notices.length === 0) return null;
  return (
    <section aria-label="Site notices" className={styles["site-notices"]}>
      <ul>
        {notices.map((notice) => {
          const Icon = icons[notice.level];
          return (
            <li className={`${styles["site-notice"]} ${styles[`site-notice-${notice.level.toLowerCase()}`]}`} key={notice.id}>
              <Icon size={20} aria-hidden="true" />
              <p>
                <strong>{noticeLevelLabels[notice.level]}: </strong>
                {notice.message}
                {notice.linkHref ? <> <HubLink className={styles["site-notice-link"]} href={notice.linkHref}>{linkText(notice)}</HubLink></> : null}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}


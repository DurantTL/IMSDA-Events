"use client";

import { NavigationLink as Link } from "@/components/navigation-link";
import { Bell, FileText, Inbox, Megaphone, MessagesSquare, Settings, Shirt, Clock3, type LucideIcon } from "lucide-react";
import { withCurrentEvent } from "@/components/staff-navigation";
import type { CommunicationsView } from "@/modules/communications/types";
import styles from "@/components/communications-tabs.module.css";

/** Every place in Communications: the six workspace views and the two pages with their own address. */
export type CommunicationsTabKey = CommunicationsView | "scheduled" | "community";

type TabSpec = { key: CommunicationsTabKey; label: string; icon: LucideIcon; page?: string };

/**
 * The one row for Communications: Announcements, Balance reminders, Shirt sizes, Message templates, Scheduled emails and
 * Delivery log, a thin divider, then Attendee community and Settings. Scheduled emails (`/communications/scheduled`) and
 * Attendee community (`/community`) are their own pages, so they are links; the rest are views of `/communications`. The
 * same row shows on all three pages. A visible tab is not authorization: each page and route checks on the server.
 */
export const COMMUNICATIONS_TABS: readonly TabSpec[] = [
  { key: "announcements", label: "Announcements", icon: Megaphone },
  { key: "reminders", label: "Balance reminders", icon: Bell },
  { key: "shirt-sizes", label: "Shirt sizes", icon: Shirt },
  { key: "templates", label: "Message templates", icon: FileText },
  { key: "scheduled", label: "Scheduled emails", icon: Clock3, page: "/communications/scheduled" },
  { key: "deliveries", label: "Delivery log", icon: Inbox },
  // The thin divider sits here.
  { key: "community", label: "Attendee community", icon: MessagesSquare, page: "/community" },
  { key: "settings", label: "Settings", icon: Settings },
];

/** Where the divider goes: before this tab. */
export const COMMUNICATIONS_DIVIDER_BEFORE: CommunicationsTabKey = "community";

export const communicationsTabId = (view: CommunicationsView) => `communications-tab-${view}`;
export const communicationsPanelId = (view: CommunicationsView) => `communications-panel-${view}`;

type Props = {
  current: CommunicationsTabKey;
  eventId: string;
  /** On `/communications`: choosing a view swaps it in place. Left out on the other two pages, where a view is a link. */
  onSelectView?: (view: CommunicationsView) => void;
  /** The view whose panel is in the page, so its button can name it (`aria-controls`). */
  panelFor?: CommunicationsView | null;
  /** The delivery log's message count, shown beside its name. */
  deliveryCount?: number;
};

export function CommunicationsTabs({ current, eventId, onSelectView, panelFor = null, deliveryCount }: Props) {
  return (
    <nav aria-label="Communication tools" className={styles.row} data-communications-tabs>
      <ul className={styles.list}>
        {COMMUNICATIONS_TABS.map(({ key, label, icon: Icon, page }) => {
          const content = (
            <>
              <Icon aria-hidden="true" className={styles.icon} size={17} /> {label}
              {key === "deliveries" && deliveryCount !== undefined && <span className="count-badge">{deliveryCount}</span>}
            </>
          );
          const aria = current === key ? "page" : undefined;
          return (
            <li className={styles.item} data-divider-before={key === COMMUNICATIONS_DIVIDER_BEFORE ? "true" : undefined} key={key}>
              {page || !onSelectView ? (
                <Link aria-current={aria} className={styles.tab} href={withCurrentEvent(page ?? `/communications${key === "announcements" ? "" : `?view=${key}`}`, eventId)}>
                  {content}
                </Link>
              ) : (
                <button
                  aria-controls={panelFor === key ? communicationsPanelId(key as CommunicationsView) : undefined}
                  aria-current={aria}
                  className={styles.tab}
                  id={communicationsTabId(key as CommunicationsView)}
                  onClick={() => onSelectView(key as CommunicationsView)}
                  type="button"
                >
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

import { Pin } from "lucide-react";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { announcementBodyForDisplay } from "@/modules/communications/message-file-rules";
import styles from "./event-announcements.module.css";

export type EventAnnouncement = {
  id: string;
  title: string;
  body: string;
  priority: "NORMAL" | "IMPORTANT" | "URGENT";
  publishedAt: string | null;
  pinnedAt?: string | null;
};

/** Published official updates, in the order the event page's loader gives them (pinned first, then newest). */
export function EventAnnouncements({ announcements }: { announcements: EventAnnouncement[] }) {
  const published = announcements.filter((announcement) => announcement.publishedAt);
  if (published.length === 0) {
    return <p className={styles.empty}>No official updates yet. News from the event team will appear here.</p>;
  }
  return (
    <ul className={styles.list}>
      {published.map((announcement) => (
        <li className={`${styles.item} ${announcement.priority === "URGENT" ? styles.urgent : announcement.priority === "IMPORTANT" ? styles.important : ""}`} key={announcement.id}>
          <div className={styles.meta}>
            {announcement.pinnedAt && <span className={styles.chip}><Pin size={14} aria-hidden="true" /> Pinned</span>}
            {announcement.priority !== "NORMAL" && <span className={styles.chip}>{announcement.priority === "URGENT" ? "Urgent" : "Important"}</span>}
            <time dateTime={announcement.publishedAt!}>{formatInConferenceTime(announcement.publishedAt!, { dateStyle: "medium", timeStyle: "short" })}</time>
          </div>
          <h3>{announcement.title}</h3>
          <p>{announcementBodyForDisplay(announcement.body)}</p>
        </li>
      ))}
    </ul>
  );
}

import Link from "next/link";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { initials } from "@/modules/club-chat/domain";
import type { ChatGroupSummary } from "@/modules/club-chat/repository";
import styles from "./club-chat.module.css";

export function ClubChatGroupList({ groups, currentId }: { groups: ChatGroupSummary[]; currentId?: string }) {
  return (
    <ul className={styles.groups}>
      {groups.map((group) => (
        <li key={group.id} className={`${styles.card} ${group.id === currentId ? styles.current : ""}`}>
          <Link className={styles.groupLink} href={`/account/groups/${encodeURIComponent(group.id)}`} aria-current={group.id === currentId ? "page" : undefined}>
            <span className={styles.avatar} aria-hidden="true">{initials(group.name)}</span>
            <span className={styles.groupText}>
              <strong>{group.name}</strong>
              <span className={styles.preview}>{group.preview}</span>
              <span className={styles.fine}>
                {group.lastAt ? formatInConferenceTime(group.lastAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}
                {group.muted ? " · Muted" : ""}
                {group.closed ? " · Closed" : ""}
              </span>
            </span>
            {group.unread > 0 && !group.muted && group.id !== currentId && (
              <span className={styles.badge}>{group.unread}<span className="sr-only"> unread messages</span></span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

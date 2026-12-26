"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { InitialsAvatar } from "@/components/initials-avatar";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { initials } from "@/modules/club-chat/domain";
import type { ChatGroupSummary } from "@/modules/club-chat/repository";
import styles from "./club-chat.module.css";

const POLL_MS = 15_000;

/** The member's groups with unread counts, asked for again every so often while the page is visible. */
export function ClubChatGroupList({ groups: initial, currentId }: { groups: ChatGroupSummary[]; currentId?: string }) {
  const router = useRouter();
  const [groups, setGroups] = useState(initial);

  useEffect(() => {
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const response = await fetch("/api/attendee/club-chat", { cache: "no-store" });
        // Access can end at any time: drop the list as soon as the server says so.
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          setGroups([]);
          router.refresh();
          return;
        }
        if (response.ok) setGroups((await response.json() as { groups: ChatGroupSummary[] }).groups);
      } catch {
        // Offline for a moment: the next round tries again.
      }
    };
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [router]);

  return (
    <ul className={styles.groups}>
      {groups.map((group) => (
        <li key={group.id} className={`${styles.card} ${group.id === currentId ? styles.current : ""}`}>
          <Link className={styles.groupLink} href={`/account/groups/${encodeURIComponent(group.id)}`} aria-current={group.id === currentId ? "page" : undefined}>
            <InitialsAvatar initials={initials(group.name)} name={group.name} tile />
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

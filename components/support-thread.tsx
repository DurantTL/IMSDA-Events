import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "@/components/support-thread.module.css";

/** The replies on a support request, oldest first. */
export function SupportThread({ replies, viewer }: { replies: { id: string; fromTeam: boolean; message: string; createdAt: Date }[]; viewer: "team" | "sender" }) {
  if (replies.length === 0) return null;
  const who = (fromTeam: boolean) => (viewer === "team" ? (fromTeam ? "Team" : "Sender") : (fromTeam ? "Our team" : "You"));
  return (
    <ul className={styles.thread}>
      {replies.map((reply) => (
        <li className={styles.reply} data-from={reply.fromTeam ? "team" : "sender"} key={reply.id}>
          <p className={styles.meta}><strong>{who(reply.fromTeam)}</strong> · {formatInConferenceTime(reply.createdAt, { dateStyle: "medium", timeStyle: "short" })}</p>
          <p className={styles.text}>{reply.message}</p>
        </li>
      ))}
    </ul>
  );
}

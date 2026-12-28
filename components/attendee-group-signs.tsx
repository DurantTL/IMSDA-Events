import type { GroupView } from "@/modules/attendee-groups/domain";
import styles from "@/components/attendee-groups.module.css";

/** A large sign per group (#89): name, location and leader, one to a printed page. */
export function AttendeeGroupSigns({ eventName, groups }: { eventName: string; groups: GroupView[] }) {
  return groups.map((group) => (
    <section aria-labelledby={`sign-${group.id}`} className={`panel ${styles.sign}`} key={group.id}>
      <p className={styles.signLine} translate="no">{eventName}</p>
      <h2 className={styles.signName} id={`sign-${group.id}`} translate="no">{group.name}</h2>
      {group.locationText && <p className={styles.signLine} translate="no">{group.locationText}</p>}
      {group.leaderName && <p className={styles.signLine}>Leader: <span translate="no">{group.leaderName}</span></p>}
    </section>
  ));
}

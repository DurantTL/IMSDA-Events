import type { CheckInArrival } from "@/modules/checkin/arrival-view";
import styles from "@/components/check-in-workspace.module.css";

/** A person's attendee groups on the check-in desk (#89): type, group and where it meets. */
export function CheckInGroups({ groups }: { groups: CheckInArrival["groups"] }) {
  return groups?.map((group) => (
    <small className={styles.groupLine} key={group.groupId}>
      {group.typeName}: <span translate="no">{group.groupName}</span>{group.locationText ? ` (${group.locationText})` : ""}
    </small>
  )) ?? null;
}

import { NOT_IN_A_GROUP, spacesText, type AttendeeView, type RosterExtra, type RosterExtras, type TypeRoster } from "@/modules/attendee-groups/domain";
import styles from "@/components/attendee-groups.module.css";

/** Room and session sign-ups, shown read only beside a person. */
export function AttendeeExtraLines({ extra }: { extra?: RosterExtra }) {
  if (!extra) return null;
  return (
    <>
      {extra.room && <span className={styles.extra}>Room or housing: <span translate="no">{extra.room}</span></span>}
      {extra.sessions && <span className={styles.extra}>Sessions: <span translate="no">{extra.sessions}</span></span>}
    </>
  );
}

/** One roster line: the name, attendee type, registration code and contact. */
export function AttendeeRosterLine({ attendee, extra }: { attendee: AttendeeView; extra?: RosterExtra }) {
  return (
    <li>
      <strong translate="no">{attendee.name}</strong>, {attendee.attendeeType}, <span translate="no">{attendee.confirmationCode}</span>
      {attendee.contactName && <>, contact <span translate="no">{attendee.contactName}</span></>}
      <AttendeeExtraLines extra={extra} />
    </li>
  );
}

/** Every group of a type, then who is in none (#89). The screen is what prints. */
export function AttendeeGroupTypeRoster({ eventName, roster, extras }: { eventName: string; roster: TypeRoster; extras: RosterExtras }) {
  const list = (members: AttendeeView[], empty: string) => (members.length === 0
    ? <p className={styles.muted}>{empty}</p>
    : <ol className={styles.roster}>{members.map((attendee) => <AttendeeRosterLine attendee={attendee} extra={extras.byAttendee[attendee.id]} key={attendee.id} />)}</ol>);
  return (
    <>
      <p className={styles.printOnly} translate="no">{eventName}</p>
      {roster.groups.length === 0 && <p className={styles.muted}>No groups of this type yet. Go back to Attendee groups and choose Add group.</p>}
      {roster.groups.map(({ group, members }) => (
        <section aria-labelledby={`group-${group.id}`} className="panel page-stack" key={group.id}>
          <h2 id={`group-${group.id}`} translate="no">{group.name}</h2>
          <p className={styles.muted}>
            Members: {spacesText(group)}.
            {group.locationText && <> Location: <span translate="no">{group.locationText}</span>.</>}
            {group.leaderName && <> Leader: <span translate="no">{group.leaderName}</span>.</>}
          </p>
          {list(members, "Nobody is in this group yet.")}
        </section>
      ))}
      <section aria-labelledby="group-unassigned" className="panel page-stack">
        <h2 id="group-unassigned">{NOT_IN_A_GROUP}</h2>
        <p className={styles.muted}>People: {roster.unassigned.length}.</p>
        {list(roster.unassigned, "Everyone has a group of this type.")}
      </section>
    </>
  );
}

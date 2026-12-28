import { UsersRound } from "lucide-react";
import type { CurrentGroup } from "@/modules/attendee-groups/domain";
import { translator, type Language } from "@/modules/i18n/translate";

/** The registration's own people and their groups (#89), only for group types staff marked not private. */
export function PublicAttendeeGroups({ language, people }: { language: Language; people: ReadonlyArray<readonly [string, { attendeeName: string; groups: CurrentGroup[] }]> }) {
  const t = translator(language);
  return (
    <section className="public-manage-card" aria-labelledby="manage-groups-title">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">{t("manage.groupsEyebrow")}</p>
        <h2 id="manage-groups-title">{t("manage.groupsTitle")}</h2>
      </div>
      <ul className="public-manage-attendees">
        {people.map(([, person], index) => (
          // Positions as keys: an internal id in a key would be sent to the browser.
          <li key={index}>
            <span><UsersRound size={17} aria-hidden="true" /></span>
            <div>
              <strong translate="no">{person.attendeeName}</strong>
              {person.groups.map((group, groupIndex) => (
                <p key={groupIndex}>
                  <span lang="en" translate="no">{group.typeName}: {group.groupName}</span>
                  {group.locationText && <><br />{t("manage.location")}: <span lang="en" translate="no">{group.locationText}</span></>}
                  {group.leaderName && <><br />{t("manage.groupLeader")}: <span translate="no">{group.leaderName}</span></>}
                </p>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

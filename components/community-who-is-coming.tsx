import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { CommunityBadges } from "@/components/community-badges";
import { InitialsAvatar, initialsFor } from "@/components/initials-avatar";
import type { CommunityBadgeKey } from "@/modules/community/points-domain";
import styles from "@/components/community-who-is-coming.module.css";

export type WhoIsComing = {
  /** The event's networking page: joining, leaving, asking to meet, blocking and reporting live there. */
  href: string;
  joined: boolean;
  /** How many people that page lists for this viewer. Never a count of registrations. */
  total: number;
  people: Array<{ id: string; displayName: string; headline: string; church: string; photo?: string; badges?: CommunityBadgeKey[] }>;
};

/** "Who is coming" on the community (#87): a side card, or a closed block above the feed on narrow screens. */
export function CommunityWhoIsComing({ who, compact = false }: { who: WhoIsComing; compact?: boolean }) {
  const count = who.total > 0 ? `${who.total} in networking` : "";
  const body = (
    <>
      {!who.joined
        ? <p className={styles.fine}>Join networking to see other adults who joined and ask to meet. You can leave at any time.</p>
        : who.total === 0
          ? <p className={styles.fine}>Nobody else has joined networking yet.</p>
          : (
            <>
              <p className={styles.fine}>{`${count}.`}</p>
              <ul className={styles.list}>
                {who.people.map((person) => (
                  <li key={person.id}>
                    <InitialsAvatar initials={initialsFor(person.displayName)} name={person.displayName} photo={person.photo} small />
                    <div>
                      <strong translate="no">{person.displayName}</strong>
                      <CommunityBadges badges={person.badges} />
                      {person.headline && <span>{person.headline}</span>}
                      {person.church && <span>Church: {person.church}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
      <Link className={`secondary-button ${styles.link}`} href={who.href}>{who.joined ? "See everyone" : "Join networking"}</Link>
    </>
  );
  return compact ? (
    <details className={`${styles.card} ${styles.compact}`}>
      <summary>Who is coming{count && <span className={styles.badge}>{count}</span>}<ChevronDown aria-hidden="true" className={styles.chevron} size={18} /></summary>
      {body}
    </details>
  ) : (
    <section className={`${styles.card} ${styles.wide}`}>
      <h2>Who is coming</h2>
      {body}
    </section>
  );
}

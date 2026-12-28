import { CalendarCheck, Camera, MessageSquare, Trophy } from "lucide-react";
import type { CommunityBadgeKey } from "@/modules/community/points-domain";
import { communityBadgeNames } from "@/modules/community/points-domain";
import styles from "./community-badges.module.css";

const icons: Record<CommunityBadgeKey, typeof Trophy> = {
  "first-event": CalendarCheck,
  "three-events": Trophy,
  "first-post": MessageSquare,
  photo: Camera,
};

/** The badges a person chose to show beside their name, each with its name in words. */
export function CommunityBadges({ badges }: { badges?: readonly CommunityBadgeKey[] }) {
  if (!badges?.length) return null;
  return (
    <ul aria-label="Badges" className={styles.badges}>
      {badges.map((badge) => {
        const Icon = icons[badge];
        return <li key={badge}><Icon aria-hidden="true" size={14} />{communityBadgeNames[badge]}</li>;
      })}
    </ul>
  );
}

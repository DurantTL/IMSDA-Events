/**
 * Community points and badges, pure rules. An account earns each kind at most once per event, so nothing can be
 * repeated for more points. Separate from club points (modules/event-points) and honors (modules/earned-awards).
 */

export const communityPointKinds = ["ATTENDED", "FIRST_POST", "FIRST_REPLY", "FIRST_POLL_VOTE", "PHOTO_SHARED"] as const;
export type CommunityPointKind = (typeof communityPointKinds)[number];

export const communityPointValues: Record<CommunityPointKind, number> = {
  ATTENDED: 10,
  FIRST_POST: 5,
  FIRST_REPLY: 3,
  FIRST_POLL_VOTE: 1,
  PHOTO_SHARED: 5,
};

export const communityPointLabels: Record<CommunityPointKind, string> = {
  ATTENDED: "Checked in at the event",
  FIRST_POST: "Wrote a first post",
  FIRST_REPLY: "Wrote a first reply",
  FIRST_POLL_VOTE: "Voted in a first poll",
  PHOTO_SHARED: "Shared an approved photo",
};

const badges = [
  { key: "first-event", name: "First event", how: "Check in at an event.", kind: "ATTENDED", needed: 1 },
  { key: "three-events", name: "Three events", how: "Check in at three events.", kind: "ATTENDED", needed: 3 },
  { key: "first-post", name: "First post", how: "Write a post in an event community.", kind: "FIRST_POST", needed: 1 },
  { key: "photo", name: "Shared a photo", how: "Have an event photo approved.", kind: "PHOTO_SHARED", needed: 1 },
] as const satisfies ReadonlyArray<{ key: string; name: string; how: string; kind: CommunityPointKind; needed: number }>;

export type CommunityBadgeKey = (typeof badges)[number]["key"];
export const communityBadgeNames = Object.fromEntries(badges.map((badge) => [badge.key, badge.name])) as Record<CommunityBadgeKey, string>;
/** The only kinds a badge rests on. */
export const communityBadgeKinds = [...new Set(badges.map((badge) => badge.kind))];

const hasBadge = (badge: (typeof badges)[number], kinds: readonly CommunityPointKind[]) => kinds.filter((kind) => kind === badge.kind).length >= badge.needed;

/** The badges these award kinds add up to: all that others are ever told. */
export function earnedCommunityBadges(kinds: readonly CommunityPointKind[]): CommunityBadgeKey[] {
  return badges.filter((badge) => hasBadge(badge, kinds)).map((badge) => badge.key);
}

export type CommunityPointEntry = {
  kind: CommunityPointKind;
  earnedAt: Date;
  event: { id: string; name: string; startsAt: Date };
};

/** The total, the badges and the history by event, newest event first. */
export function summarizeCommunityPoints(entries: readonly CommunityPointEntry[]) {
  const events = new Map<string, { id: string; name: string; startsAt: Date; points: number; entries: Array<{ kind: CommunityPointKind; label: string; points: number; earnedAt: Date }> }>();
  for (const entry of [...entries].sort((a, b) => a.earnedAt.getTime() - b.earnedAt.getTime())) {
    const event = events.get(entry.event.id) ?? { ...entry.event, points: 0, entries: [] };
    const points = communityPointValues[entry.kind];
    event.points += points;
    event.entries.push({ kind: entry.kind, label: communityPointLabels[entry.kind], points, earnedAt: entry.earnedAt });
    events.set(event.id, event);
  }
  return {
    total: entries.reduce((sum, entry) => sum + communityPointValues[entry.kind], 0),
    badges: badges.map((badge) => ({
      key: badge.key,
      name: badge.name,
      how: badge.how,
      earned: hasBadge(badge, entries.map((entry) => entry.kind)),
    })),
    events: [...events.values()].sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime()),
  };
}

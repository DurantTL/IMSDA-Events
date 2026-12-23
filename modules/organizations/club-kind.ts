/**
 * Club kind wording (#1517). Pure helpers: which kind of club a CLUB organization
 * is, and the member words the portal uses for it. Pathfinder clubs read exactly
 * as they always have.
 */
export const CLUB_KINDS = ["PATHFINDER", "ADVENTURER"] as const;
export type ClubKindValue = (typeof CLUB_KINDS)[number];

export const clubKindLabels: Record<ClubKindValue, string> = {
  PATHFINDER: "Pathfinder club",
  ADVENTURER: "Adventurer club",
};

const memberNouns: Record<ClubKindValue, { singular: string; plural: string }> = {
  PATHFINDER: { singular: "Pathfinder", plural: "Pathfinders" },
  ADVENTURER: { singular: "Adventurer", plural: "Adventurers" },
};

/** Anything that is not a known kind (a missing value from an older record) reads as a Pathfinder club. */
export function normalizeClubKind(value: string | null | undefined): ClubKindValue {
  return value === "ADVENTURER" ? "ADVENTURER" : "PATHFINDER";
}

export function clubKindLabel(kind: string | null | undefined): string {
  return clubKindLabels[normalizeClubKind(kind)];
}

/** "Pathfinder" or "Adventurer". */
export function clubMemberNoun(kind: string | null | undefined): string {
  return memberNouns[normalizeClubKind(kind)].singular;
}

/** "Pathfinders" or "Adventurers". */
export function clubMemberNounPlural(kind: string | null | undefined): string {
  return memberNouns[normalizeClubKind(kind)].plural;
}

/** The staff orders filter's `clubType` search param: a known kind, or null for All (missing, repeated or invalid). */
export function parseClubKindFilter(value: string | string[] | null | undefined): ClubKindValue | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  return (CLUB_KINDS as readonly string[]).includes(upper) ? (upper as ClubKindValue) : null;
}

/**
 * A portal sentence in the club's own member word (#1517): "Not a Pathfinder" reads "Not an Adventurer" for an Adventurer
 * club. A Pathfinder club's sentence is returned exactly as written. For fixed wording only, never for names people typed.
 */
export function clubMemberWording(text: string, kind: string | null | undefined): string {
  if (normalizeClubKind(kind) === "PATHFINDER") return text;
  return text.replace(/\b([Aa]) Pathfinder\b/g, "$1n Adventurer").replace(/Pathfinder/g, "Adventurer");
}

/**
 * Whether an event offered to these kinds of club is offered to this one (#1517). An event with no choice recorded is
 * offered to both.
 */
export function eventOffersClubKind(eventKinds: readonly string[] | null | undefined, clubKind: string | null | undefined): boolean {
  return !eventKinds?.length || eventKinds.includes(normalizeClubKind(clubKind));
}

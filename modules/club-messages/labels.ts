/**
 * Club message limits and labels (#1691) that the browser form also uses. Client-safe: no node or server imports.
 */

export const CLUB_MESSAGE_SUBJECT_MAX = 120;
export const CLUB_MESSAGE_BODY_MAX = 5000;
export const CLUB_MESSAGE_REQUEST_ID_MAX = 64;

/** The Adventurer classes (#841), offered in an Adventurer club's message form. */
export const ADVENTURER_MESSAGE_CLASS_LEVELS = ["LITTLE_LAMB", "EAGER_BEAVER", "BUSY_BEE", "SUNBEAM", "BUILDER", "HELPING_HAND"] as const;

/** The Pathfinder class levels a parents message can be limited to, in the order the roster lists them. */
export const CLUB_MESSAGE_CLASS_LEVELS = ["FRIEND", "COMPANION", "EXPLORER", "RANGER", "VOYAGER", "GUIDE", "TLT", "BASIC_STAFF_TRAINING", "MASTER_GUIDE"] as const;
export type ClubMessageClassLevel = (typeof CLUB_MESSAGE_CLASS_LEVELS)[number] | (typeof ADVENTURER_MESSAGE_CLASS_LEVELS)[number];

export function clubMessageClassLevelsFor(clubKind: string | null | undefined): readonly ClubMessageClassLevel[] {
  return clubKind === "ADVENTURER" ? ADVENTURER_MESSAGE_CLASS_LEVELS : CLUB_MESSAGE_CLASS_LEVELS;
}

export const clubMessageClassLabels: Record<ClubMessageClassLevel, string> = {
  LITTLE_LAMB: "Little Lamb",
  EAGER_BEAVER: "Eager Beaver",
  BUSY_BEE: "Busy Bee",
  SUNBEAM: "Sunbeam",
  BUILDER: "Builder",
  HELPING_HAND: "Helping Hand",
  FRIEND: "Friend",
  COMPANION: "Companion",
  EXPLORER: "Explorer",
  RANGER: "Ranger",
  VOYAGER: "Voyager",
  GUIDE: "Guide",
  TLT: "Teen Leadership Training",
  BASIC_STAFF_TRAINING: "Basic Staff Training",
  MASTER_GUIDE: "Master Guide",
};

/** Staff are roster adults of type STAFF; "other adults" are roster adults of type ADULT. */
export const CLUB_MESSAGE_STAFF_TYPES = ["STAFF", "ADULT"] as const;
export type ClubMessageStaffType = (typeof CLUB_MESSAGE_STAFF_TYPES)[number];

export const clubMessageStaffTypeLabels: Record<ClubMessageStaffType, string> = {
  STAFF: "Club staff",
  ADULT: "Other adults on the roster",
};

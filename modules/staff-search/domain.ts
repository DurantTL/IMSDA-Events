import { searchTerms as splitSearchTerms } from "@/lib/server-search";

/**
 * Staff record search (#1837), pure parts: limits, the query, and the shapes the header search shows. No database,
 * no authorization: who may see which group is decided in `service.ts`, next to the read.
 */

/** Most records shown in each group; one more is read to know whether "See all results" is needed. */
export const STAFF_SEARCH_GROUP_LIMIT = 5;
/** The query is cut to this length before it is split. */
export const STAFF_SEARCH_MAX_QUERY_LENGTH = 80;
const MAX_TERMS = 4;
/** Requests one signed-in account may make per minute (the box is debounced; this only stops a runaway script). */
export const STAFF_SEARCH_REQUESTS_PER_MINUTE = 240;

export type StaffSearchGroupKey = "clubs" | "events" | "churches" | "people" | "members";

export type StaffSearchClub = {
  id: string;
  name: string;
  city: string | null;
  sponsoringChurch: string | null;
  isActive: boolean;
  href: string;
};

export type StaffSearchEvent = {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  href: string;
};

export type StaffSearchChurch = {
  id: string;
  name: string;
  city: string | null;
  href: string;
};

/** What a person is, in words: a staff login, a website account, or both linked as one person. */
export const staffSearchPersonKinds = ["Staff login", "Website account", "Staff login and website account"] as const;

/** One person (#1854). Name and kind only: never a phone, birth date, address, role, event or health detail. */
export type StaffSearchPerson = {
  /** The staff login id when there is one, else the website account id. */
  id: string;
  /** The display name, or the email when the account has no name (what People & access lists). */
  name: string;
  kind: (typeof staffSearchPersonKinds)[number];
  href: string;
};

/** What a person on a club roster is, in words (#2105). Underage children are not club members and are never searched. */
export const staffSearchMemberTypes = ["Pathfinder", "Adventurer", "Staff or adult"] as const;

/**
 * One person on a club roster (#2105). The whole list of what a result may hold is `STAFF_SEARCH_MEMBER_FIELDS`: the name,
 * the club and the member type, and the link. Never a birth date, age, grade, school, guardian, address, phone, email,
 * photo, note, form answer or health detail.
 */
export type StaffSearchClubMember = {
  /** The roster row id. */
  id: string;
  name: string;
  clubId: string;
  club: string;
  memberType: (typeof staffSearchMemberTypes)[number];
  /** The audited open route, never the destination itself. */
  href: string;
};

/** Every field a club member result may hold; the guard test checks results hold nothing else. */
export const STAFF_SEARCH_MEMBER_FIELDS = ["id", "name", "clubId", "club", "memberType", "href"] as const;

/** Every column the roster read may select for this group (plus the club kind, used only to say Pathfinder or Adventurer). */
export const STAFF_SEARCH_MEMBER_SELECT = {
  id: true,
  attendeeType: true,
  person: { select: { firstName: true, lastName: true } },
  organization: { select: { id: true, name: true, clubKind: true } },
} as const;

/** The fewest letters a search word needs before club members are searched (#2105). */
export const STAFF_SEARCH_MEMBER_MIN_LETTERS = 3;

/** Whether at least one word has enough letters to search people on rosters. Every word must still match, so a short word only narrows the search. */
export function clubMemberTermsAllowed(terms: readonly string[]): boolean {
  return terms.some((term) => (term.match(/\p{L}/gu)?.length ?? 0) >= STAFF_SEARCH_MEMBER_MIN_LETTERS);
}

export function staffSearchMemberType(input: { attendeeType: string; clubKind: string }): (typeof staffSearchMemberTypes)[number] {
  if (input.attendeeType === "YOUTH") return input.clubKind === "ADVENTURER" ? "Adventurer" : "Pathfinder";
  return "Staff or adult";
}

/** Where a club member result links: the route that checks the viewer again, writes the audit entry and redirects. */
export const staffClubMemberOpenHref = (memberId: string) => `/api/staff/search/open/club-member/${encodeURIComponent(memberId)}`;

/** The anchor on the staff club page's roster row. */
export const staffClubMemberRowHref = (organizationId: string, memberId: string, clubYear?: string | null, currentClubYear?: string) =>
  `${staffClubHref(organizationId)}${clubYear && clubYear !== currentClubYear ? `?year=${encodeURIComponent(clubYear)}` : ""}#member-${encodeURIComponent(memberId)}`;

/** The Youth directory filtered to one club (it has no name filter). */
export const youthDirectoryClubHref = (organizationId: string) => withQuery("/admin/youth", { club: organizationId });

export type StaffSearchGroup<T> = {
  items: T[];
  /** True when more than `STAFF_SEARCH_GROUP_LIMIT` records match. */
  more: boolean;
  /** A page this viewer may open that takes the same words, or null when there is none. */
  seeAllHref: string | null;
};

export type StaffSearchResult = {
  query: string;
  clubs: StaffSearchGroup<StaffSearchClub>;
  events: StaffSearchGroup<StaffSearchEvent>;
  churches: StaffSearchGroup<StaffSearchChurch>;
  people: StaffSearchGroup<StaffSearchPerson>;
  members: StaffSearchGroup<StaffSearchClubMember>;
};

export function emptyStaffSearchResult(query = ""): StaffSearchResult {
  const empty = <T,>(): StaffSearchGroup<T> => ({ items: [], more: false, seeAllHref: null });
  return { query, clubs: empty(), events: empty(), churches: empty(), people: empty(), members: empty() };
}

/** The query as searched: NFKC-normalised, length-capped, whitespace collapsed. Blank when it holds no letter or digit. */
export function cleanStaffSearchQuery(value: string | null | undefined): string {
  const text = (value ?? "").slice(0, STAFF_SEARCH_MAX_QUERY_LENGTH).normalize("NFKC").trim().replace(/\s+/g, " ");
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

export function staffSearchTerms(query: string): string[] {
  return splitSearchTerms(query, { maxTerms: MAX_TERMS, maxQueryLength: STAFF_SEARCH_MAX_QUERY_LENGTH });
}

/** The first and last instant (UTC) of a four-digit year, for matching an event by the year it starts in. */
export function yearRange(term: string): { gte: Date; lt: Date } | null {
  if (!/^\d{4}$/.test(term)) return null;
  const year = Number(term);
  return { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) };
}

export const staffClubHref = (organizationId: string) => `/admin/organizations/${encodeURIComponent(organizationId)}/club`;

const withQuery = (path: string, params: Record<string, string>) => `${path}?${new URLSearchParams(params).toString()}`;

/** The person page People & access opens: the staff login's when there is one, else the website account's. */
export function staffPersonHref(person: { staffId: string | null; accountId: string | null }): string {
  return person.staffId
    ? `/admin/people/staff/${encodeURIComponent(person.staffId)}`
    : `/admin/people/account/${encodeURIComponent(person.accountId ?? "")}`;
}

/** Where each group's "See all results" goes, per role. Sysadmin-only directories are never offered to anyone else. */
export function staffSearchSeeAllHref(input: { group: StaffSearchGroupKey; query: string; systemAdmin: boolean; clubsAdministration: boolean }): string | null {
  const { group, query } = input;
  // People & access takes the same words for both roles that may open it (a Clubs Administrator's list is club people only).
  if (group === "people") return input.clubsAdministration ? withQuery("/admin/people", { q: query }) : null;
  if (group === "clubs") {
    if (input.systemAdmin) return withQuery("/admin/organizations", { kind: "CLUB", q: query });
    return input.clubsAdministration ? withQuery("/admin/clubs", { q: query }) : null;
  }
  // Club members have no page that searches by name across clubs; the service offers the club page or the Youth directory.
  if (group === "members") return null;
  if (group === "churches") return input.systemAdmin ? withQuery("/admin/organizations", { kind: "CHURCH", q: query }) : null;
  // The assigned-events page takes no words, so only the system-wide directory is offered.
  return input.systemAdmin ? withQuery("/admin/events", { q: query }) : null;
}

/** The directory view filtered to exactly one church (there is no single church page). */
export function staffChurchHref(name: string): string {
  return withQuery("/admin/organizations", { kind: "CHURCH", q: name.slice(0, STAFF_SEARCH_MAX_QUERY_LENGTH) });
}

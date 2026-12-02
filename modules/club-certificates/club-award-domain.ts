/**
 * Conference certificates for whole-club awards (#2052), pure. A Clubs Administrator or system administrator names an award,
 * picks a date and one or more active clubs, and prints a certificate of recognition for each club. It is recorded with a
 * verification number like the clubs' own certificates (kind `CLUB_AWARD`, no person), so the public check page can say
 * it is genuine. Nothing is sent to anyone.
 */

import { CERTIFICATES_PRINT_MAX, certificateActiveKey, isCalendarDate } from "@/modules/club-certificates/domain";

export const CLUB_AWARD_NAME_MAX = 80;

/** The most clubs one print holds (print links get long); the same cap as the clubs' own certificates. */
export const CLUB_AWARDS_PRINT_MAX = CERTIFICATES_PRINT_MAX;

/** The most issued award certificates the page lists. */
export const ISSUED_CLUB_AWARDS_LIST_MAX = 50;

/** The award name tidied: spaces at the ends dropped and runs of spaces made one. Null when it is blank, too long, or has a line break. */
export function parseClubAwardName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/[\r\n\u2028\u2029]/.test(value)) return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name.length === 0 || name.length > CLUB_AWARD_NAME_MAX ? null : name;
}

/**
 * A stable key for an award name: spaces squeezed and capitals folded, nothing else. Punctuation and non-Latin letters are
 * kept, so two different names never share a key and the key is never empty (the name is required).
 */
export function clubAwardRefId(name: string): string {
  return name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The unique key that allows one valid certificate per club, award and date; the record drops it when withdrawn. */
export function clubAwardActiveKey(parts: { organizationId: string; awardName: string; awardDate: string }): string {
  return certificateActiveKey({ organizationId: parts.organizationId, personId: "", kind: "CLUB_AWARD", refId: clubAwardRefId(parts.awardName), completedOn: parts.awardDate });
}

export type ClubAwardInput = { awardName: string; awardDate: string; clubIds: string[] };

export type ClubAwardInputResult = { ok: true; input: ClubAwardInput } | { ok: false; message: string };

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/** The print page's query (`award`, `date`, and one or more `club`): well formed and distinct, or the reason it is not. */
export function parseClubAwardQuery(query: { award?: string | string[]; date?: string | string[]; club?: string | string[] }): ClubAwardInputResult {
  const awardName = parseClubAwardName(one(query.award));
  if (!awardName) return { ok: false, message: `Enter an award name of up to ${CLUB_AWARD_NAME_MAX} characters, on one line.` };
  const awardDate = one(query.date).trim();
  if (!isCalendarDate(awardDate)) return { ok: false, message: "Pick the award date." };
  const raw = Array.isArray(query.club) ? query.club : query.club ? [query.club] : [];
  const clubIds: string[] = [];
  for (const value of raw.flatMap((part) => part.split(","))) {
    const id = value.trim();
    if (id.length === 0 || id.length > 64 || clubIds.includes(id)) continue;
    clubIds.push(id);
    if (clubIds.length >= CLUB_AWARDS_PRINT_MAX) break;
  }
  if (clubIds.length === 0) return { ok: false, message: "Pick at least one club." };
  return { ok: true, input: { awardName, awardDate, clubIds } };
}

/** The query string for the print link (the layout is added by the print page). */
export function clubAwardPrintQuery(input: ClubAwardInput): URLSearchParams {
  const query = new URLSearchParams();
  query.set("award", input.awardName);
  query.set("date", input.awardDate);
  for (const id of input.clubIds) query.append("club", id);
  return query;
}

/** One row of "Issued club award certificates". */
export type IssuedClubAwardRow = {
  id: string;
  code: string;
  clubName: string;
  awardName: string;
  awardDate: string;
  issuedAt: string;
  voidedAt: string | null;
};

/** A club that can be picked on the award page. */
export type ClubAwardClubOption = { id: string; name: string; city: string | null };

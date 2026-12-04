/**
 * Honor search by requirement text (#2112). Pure, so the route, the repository and their tests share one rule for what
 * a typed search turns into and how the matching line is shortened.
 */

/** The longest search text read; anything beyond is ignored. */
export const REQUIREMENT_SEARCH_MAX_LENGTH = 80;
/** Most words used; a longer search keeps its first words. */
export const REQUIREMENT_SEARCH_MAX_WORDS = 5;
/** What the route returns. A picker keeps the first 8 that it offers and does not already show. */
export const REQUIREMENT_SEARCH_FETCH_LIMIT = 24;
const SNIPPET_LENGTH = 140;

/** The typed words (letters and digits, lower case), or null when there is nothing worth searching (no word of 3+ characters). */
export function requirementSearchWords(query: string | null | undefined): string[] | null {
  const words = (query ?? "")
    .slice(0, REQUIREMENT_SEARCH_MAX_LENGTH)
    .toLocaleLowerCase("en-US")
    .replace(/['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, REQUIREMENT_SEARCH_MAX_WORDS);
  return words.some((word) => word.length >= 3) ? words : null;
}

/** Whether `word` starts a word of `text`, ignoring case. */
export function textHasWordStart(text: string, word: string) {
  const lower = text.toLocaleLowerCase("en-US");
  for (let at = lower.indexOf(word); at !== -1; at = lower.indexOf(word, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(lower[at - 1]!)) return true;
  }
  return false;
}

/** A short piece of a requirement line around the first typed word that starts a word in it, with "..." where it was cut. */
export function requirementSnippet(text: string, words: readonly string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= SNIPPET_LENGTH) return flat;
  const lower = flat.toLocaleLowerCase("en-US");
  let at = 0;
  for (const word of words) {
    for (let found = lower.indexOf(word); found !== -1; found = lower.indexOf(word, found + 1)) {
      if (found === 0 || !/[\p{L}\p{N}]/u.test(lower[found - 1]!)) { at = found; break; }
    }
    if (at > 0) break;
  }
  const start = Math.max(0, Math.min(at - 40, flat.length - SNIPPET_LENGTH));
  const end = Math.min(flat.length, start + SNIPPET_LENGTH);
  return `${start > 0 ? "..." : ""}${flat.slice(start, end).trim()}${end < flat.length ? "..." : ""}`;
}

export type HonorRequirementMatch = { honorId: string; snippet: string };

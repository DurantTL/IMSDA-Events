/**
 * "Close" matching for the honors spreadsheet: a misspelling, a common
 * nickname, or a shortened honor name. A close match is only ever offered for
 * the director to accept; nothing here chooses it for them. Pure.
 *
 * Every function takes text already passed through `normalizeGridText`.
 */

/** One letter added, dropped, changed, or two neighbors swapped; nothing more. */
export function withinOneEdit(a: string, b: string) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start += 1;
  if (a.length === b.length) {
    if (a.slice(start + 1) === b.slice(start + 1)) return true;
    return a[start] === b[start + 1] && a[start + 1] === b[start] && a.slice(start + 2) === b.slice(start + 2);
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  return shorter.slice(start) === longer.slice(start + 1);
}

/** A misspelling is only believed in a word long enough that one letter doesn't make it another word. */
const MIN_TYPO_LENGTH = 4;
const misspelled = (a: string, b: string) => Math.min(a.length, b.length) >= MIN_TYPO_LENGTH && withinOneEdit(a, b);

/** Each line is one given name and what it is often shortened to. */
const NICKNAMES = [
  "abigail abby abbie gail", "alexander alex xander", "alexandra alex lexi lexie", "allison ally allie", "amanda mandy",
  "andrew andy drew", "anthony tony", "benjamin ben benji", "brandon bran", "cameron cam", "charles charlie chuck",
  "charlotte charlie lottie", "christian chris", "christina chris tina", "christopher chris", "daniel dan danny",
  "david dave davey", "deborah debbie deb", "edward ed eddie ted", "elizabeth liz lizzie beth eliza libby betsy",
  "emily em emmy", "gabriel gabe", "gabriella gabby ella", "gregory greg", "isabella bella izzy isa", "jacob jake",
  "james jim jimmy jamie", "jennifer jen jenny", "jessica jess jessie", "jonathan jon", "joseph joe joey", "joshua josh",
  "katherine kate katie kathy kat", "catherine cathy cate katie", "kathryn kate katie", "kimberly kim",
  "madeline maddie maddy", "madison maddie maddy", "margaret maggie meg peggy", "matthew matt", "michael mike mikey",
  "natalie nat", "nathan nate", "nathaniel nate nathan nat", "nicholas nick nicky", "olivia liv livvy", "patricia pat trish",
  "rebecca becky becca", "richard rick ricky rich", "robert rob bob bobby robbie", "samantha sam sammy", "samuel sam sammy",
  "stephanie steph", "stephen steve", "steven steve", "theodore theo teddy", "thomas tom tommy", "timothy tim timmy",
  "victoria vicky tori", "william will bill billy liam", "zachary zach zack",
].map((line) => new Set(line.split(" ")));

export const sameGivenName = (a: string, b: string) => a === b || NICKNAMES.some((names) => names.has(a) && names.has(b));

export type NameParts = { first: string; last: string };

/**
 * Whether a typed name is close to a roster name: the given name is the same,
 * a nickname or one letter off, and so is the last name, with at most one of the
 * two misspelled.
 */
export function closeName(typed: NameParts, member: NameParts) {
  if (!typed.first || !typed.last) return false;
  const firstSame = sameGivenName(typed.first, member.first);
  const lastSame = typed.last === member.last || typed.last.replaceAll(" ", "") === member.last.replaceAll(" ", "");
  if (firstSame && lastSame) return true;
  if (firstSame) return misspelled(typed.last, member.last);
  return lastSame && misspelled(typed.first, member.first);
}

const WORD_FORMS: Record<string, string> = { i: "1", ii: "2", iii: "3", iv: "4", adv: "advanced", advan: "advanced" };
const SKIPPED_WORDS = new Set(["the", "and", "of", "honor"]);

/** The words of an honor title with numerals, "Adv" and plurals folded together. */
export function honorWords(title: string) {
  return title
    .split(" ")
    .filter((word) => word && !SKIPPED_WORDS.has(word))
    .map((word) => WORD_FORMS[word] ?? (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word));
}

/** Levels and "Advanced" tell two different honors apart, so they are never guessed at. */
const isExactWord = (word: string) => word === "advanced" || /^\d+$/.test(word);

/** How a typed word can stand for a catalog word: the same, cut short, or misspelled. Null when it can't. */
function wordFit(typed: string, word: string): "same" | "short" | "typo" | null {
  if (typed === word) return "same";
  if (isExactWord(typed) || isExactWord(word)) return null;
  if (typed.length >= MIN_TYPO_LENGTH && word.startsWith(typed)) return "short";
  return misspelled(typed, word) ? "typo" : null;
}

/**
 * Whether a typed title is close to a catalog title: the same words in order,
 * allowing words cut short and at most one misspelling.
 */
export function closeHonor(typed: readonly string[], title: readonly string[]) {
  if (typed.length === 0 || typed.length !== title.length) return typed.length > 0 && typed.join("") === title.join("");
  let typos = 0;
  for (let index = 0; index < typed.length; index += 1) {
    const fit = wordFit(typed[index]!, title[index]!);
    if (!fit) return false;
    if (fit === "typo") typos += 1;
  }
  return typos <= 1;
}

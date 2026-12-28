/**
 * The public event page's lines that the server writes with a date or a number in them (#2057): the registration status
 * and its explanation. Each English pattern maps to a `ui.event.*` line. Anything that matches none comes back null, so
 * the page shows it as written and marks it English. `tests/spanish-pages-shared-words-2057.test.ts` checks every lifecycle state.
 */
import { formatDate, type Language } from "@/modules/i18n/translate";
import { uiWord, type UiWords } from "@/lib/ui-words";

const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "December 5, 2026" in the page's language. */
function date(language: Language, text: string) {
  const match = /^(\w+) (\d{1,2}), (\d{4})$/.exec(text);
  const month = match ? months.indexOf(match[1]!) : -1;
  if (!match || month < 0) return text;
  return formatDate(language, new Date(Date.UTC(Number(match[3]), month, Number(match[2]), 12)), { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** "February" or "February 2028" in the page's language. */
function month(language: Language, text: string) {
  const [name, year] = text.split(" ");
  const index = months.indexOf(name!);
  if (index < 0) return text;
  return formatDate(language, new Date(Date.UTC(Number(year ?? 2000), index, 15)), { month: "long", ...(year ? { year: "numeric" as const } : {}), timeZone: "UTC" });
}

export function eventLine(language: Language, words: UiWords | null, text: string): string | null {
  if (!words) return text;
  if (words[text]) return words[text]!;
  const w = (english: string, values?: Record<string, string | number>) => uiWord(words, english, values);
  let match = /^(Registration|Club registration) opens in (\d+) days$/.exec(text);
  if (match) return w(`${match[1]} opens in {days} days`, { days: match[2]! });
  match = /^(Registration|Club registration) opens in ([A-Z]\w+(?: \d{4})?)$/.exec(text);
  if (match) return w(`${match[1]} opens in {month}`, { month: month(language, match[2]!) });
  match = /^Online registration is no longer available on (\w+ \d{1,2}, \d{4})\. Contact the event team if you need help\.$/.exec(text);
  if (match) return w("Online registration is no longer available on {date}. Contact the event team if you need help.", { date: date(language, match[1]!) });
  // The closed line with no date reads the same as the ended one.
  match = /^Registration opens (\w+ \d{1,2}, \d{4})\. Review the event details below in the meantime\.$/.exec(text);
  if (match) return w("Registration opens {date}. Review the event details below in the meantime.", { date: date(language, match[1]!) });
  match = /^Online registration is available(?: through (\w+ \d{1,2}, \d{4}))?\.(?: (\d+) spots? currently remain\.)?$/.exec(text);
  if (match) {
    const open = match[1]
      ? w("Online registration is available through {date}.", { date: date(language, match[1]) })
      : w("Online registration is available.");
    const left = match[2] ? ` ${w(match[2] === "1" ? "{count} spot currently remain." : "{count} spots currently remain.", { count: match[2] })}` : "";
    return open + left;
  }
  return null;
}

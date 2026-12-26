/**
 * The small message helper behind the translated pages (#2057): `{name}` placeholders, ICU-style plurals
 * (`{count, plural, =0 {..} one {# ..} other {# ..}}`, chosen with `Intl.PluralRules`) and `Intl` dates. English is the
 * fallback for any missing line. Kept in the repo instead of a library: a few pages need only this.
 */
import { en, type MessageKey } from "@/modules/i18n/messages/en";
import { es } from "@/modules/i18n/messages/es";

export type { MessageKey };
export const languages = ["en", "es"] as const;
export type Language = (typeof languages)[number];
export const DEFAULT_LANGUAGE: Language = "en";
/** The cookie that keeps a visitor's choice. */
export const LANGUAGE_COOKIE = "site-language";

export function toLanguage(value: unknown): Language {
  return value === "es" ? "es" : DEFAULT_LANGUAGE;
}

export type MessageValues = Record<string, string | number>;

const catalogs: Record<Language, Partial<Record<MessageKey, string>>> = { en, es };

/** The end of the `{...}` block that opens at `start`, counting nested braces. */
function closingBrace(text: string, start: number) {
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === "{") depth += 1;
    else if (text[index] === "}" && (depth -= 1) === 0) return index;
  }
  return -1;
}

function expandPlurals(language: Language, template: string, values: MessageValues): string {
  const head = /\{(\w+), plural, /.exec(template);
  if (!head) return template;
  const end = closingBrace(template, head.index);
  if (end < 0) return template;
  const count = Number(values[head[1]]);
  const body = template.slice(head.index + head[0].length, end);
  const forms = new Map<string, string>();
  const form = /(=\d+|\w+) \{/g;
  for (let match = form.exec(body); match; match = form.exec(body)) {
    const open = match.index + match[0].length - 1;
    const close = closingBrace(body, open);
    if (close < 0) break;
    forms.set(match[1], body.slice(open + 1, close));
    form.lastIndex = close + 1;
  }
  const chosen = forms.get(`=${count}`) ?? forms.get(new Intl.PluralRules(language).select(count)) ?? forms.get("other") ?? "";
  const number = new Intl.NumberFormat(language).format(count);
  return template.slice(0, head.index) + chosen.replaceAll("#", number) + expandPlurals(language, template.slice(end + 1), values);
}

export function formatMessage(language: Language, template: string, values: MessageValues = {}): string {
  return expandPlurals(language, template, values).replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

/** The message template for a key, English when the language has no line for it. */
export function messageTemplate(language: Language, key: MessageKey): string {
  return catalogs[language][key] ?? en[key];
}

export function translator(language: Language) {
  return (key: MessageKey, values?: MessageValues) => formatMessage(language, messageTemplate(language, key), values);
}

export type Translate = ReturnType<typeof translator>;

/** A date in the chosen language, through `Intl`. */
export function formatDate(language: Language, date: Date, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(language === "es" ? "es-US" : "en-US", options).format(date);
}

/**
 * Words the server answered with, shown on a translated page. Known lines (`server.*` keys, whose English is the
 * server's own text) come back translated; anything else is returned as written, flagged as not translated.
 */
export function translateServerText(language: Language, text: string): { text: string; translated: boolean } {
  if (language === "en") return { text, translated: true };
  const keys = Object.keys(en) as MessageKey[];
  if (keys.some((key) => catalogs[language][key] === text)) return { text, translated: true };
  const key = keys.find((candidate) => (candidate.startsWith("server.") || candidate.startsWith("unsaved.")) && en[candidate] === text);
  const known = key ? catalogs[language][key] : undefined;
  return known ? { text: known, translated: true } : { text, translated: false };
}

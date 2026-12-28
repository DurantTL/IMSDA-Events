/**
 * Screen words for parts drawn both on translated and English-only pages (#2057). The component keeps its English words
 * and looks them up here; with no words (every English page) the English shows unchanged. The Spanish comes from the
 * `ui.*` lines of the message files, built by the server or by `PageLanguage`, so this file and its users import none.
 */
export type UiWords = Readonly<Record<string, string>>;

/** `english` in the page's language, with `{name}` placeholders filled. */
export function uiWord(words: UiWords | null | undefined, english: string, values?: Record<string, string | number>): string {
  const template = words?.[english] ?? english;
  return values ? template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole)) : template;
}

/** `lang="en"` for a server or staff text on a translated page that has no line of its own; otherwise nothing. */
export function uiLang(words: UiWords | null | undefined, text?: string): "en" | undefined {
  if (!words) return undefined;
  return text !== undefined && (Object.prototype.hasOwnProperty.call(words, text) || Object.values(words).includes(text)) ? undefined : "en";
}

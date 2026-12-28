import { en, type MessageKey } from "@/modules/i18n/messages/en";
import { translator, type Language } from "@/modules/i18n/translate";
import type { UiWords } from "@/lib/ui-words";

/** The `ui.*` lines as English-to-translation words (#2057); null in English, where components show their own words. */
export function uiWordsFor(language: Language): UiWords | null {
  if (language === "en") return null;
  const t = translator(language);
  const keys = (Object.keys(en) as MessageKey[]).filter((key) => key.startsWith("ui."));
  // The template itself (no values), so `uiWord` fills the placeholders.
  return Object.fromEntries(keys.map((key) => [en[key], t(key)]));
}

/** Everything a `SharedWordsContext` holds, for the server to hand to a client provider; null in English. */
export function sharedWordsFor(language: Language) {
  const ui = uiWordsFor(language);
  if (!ui) return null;
  const t = translator(language);
  return { backToEvents: t("common.backToEvents"), comingSoon: t("common.comingSoon"), ui };
}

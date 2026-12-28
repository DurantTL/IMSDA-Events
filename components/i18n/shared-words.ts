"use client";

import { createContext, useContext, useMemo } from "react";
import { uiLang, uiWord, type UiWords } from "@/lib/ui-words";

/**
 * The words of the parts that English-only pages also draw (#2057). `PageLanguage` fills it on a translated page; with
 * none, each part shows its own English. It imports no message files, so those stay out of other bundles.
 */
export const SharedWordsContext = createContext<{ backToEvents: string; comingSoon: string; ui?: UiWords } | null>(null);

/** `w("English words")` in the page's language; `lang(text)` marks text that stays English. */
export function useUi() {
  const words = useContext(SharedWordsContext)?.ui ?? null;
  return useMemo(() => ({
    w: (english: string, values?: Record<string, string | number>) => uiWord(words, english, values),
    lang: (text?: string) => uiLang(words, text),
    translated: words !== null,
  }), [words]);
}

/** One fixed line, usable from a server component. */
export function UiWord({ text, values }: { text: string; values?: Record<string, string | number> }) {
  return useUi().w(text, values);
}

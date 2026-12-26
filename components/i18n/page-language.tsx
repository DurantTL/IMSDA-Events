"use client";

import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import {
  DEFAULT_LANGUAGE,
  translateServerText,
  translator,
  type Language,
} from "@/modules/i18n/translate";
import { SharedWordsContext } from "@/components/i18n/shared-words";
import { setLeaveDialogWords } from "@/components/unsaved-changes-registry";

const LanguageContext = createContext<Language>(DEFAULT_LANGUAGE);

/**
 * Sets the language for a translated page (#2057). While Spanish shows it also keeps `<html lang="es">`, including after
 * moving here without a full page load, and puts it back on the way out. Outside this provider everything is English.
 * It adds no element of its own.
 */
export function PageLanguage({ language, children }: { language: Language; children: ReactNode }) {
  useEffect(() => {
    if (language === DEFAULT_LANGUAGE) return;
    document.documentElement.lang = language;
    const t = translator(language);
    // The unsaved-changes dialog is drawn by the root layout, outside this provider.
    setLeaveDialogWords({ title: t("unsaved.title"), keep: t("unsaved.keep"), leave: t("unsaved.leave"), message: (text) => translateServerText(language, text) });
    return () => {
      document.documentElement.lang = DEFAULT_LANGUAGE;
      setLeaveDialogWords(null);
    };
  }, [language]);
  const words = useMemo(() => {
    if (language === DEFAULT_LANGUAGE) return null;
    const t = translator(language);
    return { backToEvents: t("common.backToEvents"), comingSoon: t("common.comingSoon") };
  }, [language]);
  return (
    <LanguageContext.Provider value={language}>
      <SharedWordsContext.Provider value={words}>{children}</SharedWordsContext.Provider>
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}

export function useTranslation() {
  const language = useLanguage();
  return useMemo(() => ({
    language,
    t: translator(language),
    /** An answer from the server: in Spanish when known, else as written and marked as English. */
    serverText: (text: string): ReactNode => {
      const result = translateServerText(language, text);
      return result.translated ? result.text : <span lang="en">{result.text}</span>;
    },
  }), [language]);
}

/**
 * Marks a part that is still English on a Spanish page, so browsers and screen readers treat it as English. It changes
 * no layout (`display: contents`) and, in English, adds nothing at all.
 */
export function EnglishContent({ language, children }: { language: Language; children: ReactNode }) {
  if (language === DEFAULT_LANGUAGE) return <>{children}</>;
  return (
    <div lang="en" style={{ display: "contents" }}>
      {/* Shared parts inside show their own English too. */}
      <SharedWordsContext.Provider value={null}>{children}</SharedWordsContext.Provider>
    </div>
  );
}

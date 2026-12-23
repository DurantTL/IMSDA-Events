"use client";

import { ExactValue } from "@/components/exact-value";
import { useLanguage } from "@/components/i18n/page-language";
import { LANGUAGE_COOKIE, translator, type Language } from "@/modules/i18n/translate";
import styles from "./language-switch.module.css";

/** Each language by its own name, never translated. */
const names: Record<Language, string> = { en: "English", es: "Español" };

/** Keeps the choice for a year and reloads, so the server draws the page in that language. */
function choose(language: Language) {
  document.cookie = `${LANGUAGE_COOKIE}=${language}; Path=/; Max-Age=31536000; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`;
  window.location.reload();
}

/** The English / Español choice (#2057). Pages show it only while the platform switch is on. */
export function LanguageSwitch({ offered }: { offered: boolean }) {
  const current = useLanguage();
  if (!offered) return null;
  return (
    <div aria-label={translator(current)("common.language")} className={styles.switch} role="group">
      {(Object.keys(names) as Language[]).map((language) => (
        <button aria-pressed={language === current} className={`secondary-button ${styles.choice}`} key={language} lang={language} onClick={() => choose(language)} type="button">
          <ExactValue>{names[language]}</ExactValue>
        </button>
      ))}
    </div>
  );
}

"use client";

import { createContext, useContext, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { SharedWordsContext } from "@/components/i18n/shared-words";
import { isTranslatedPath } from "@/modules/i18n/paths";
import type { UiWords } from "@/lib/ui-words";

type ScreenWords = { backToEvents: string; comingSoon: string; ui: UiWords };

const ScreenWordsContext = createContext<ScreenWords | null>(null);

/**
 * The words for loading, error and not-found screens (#2057), which draw outside a page's `PageLanguage`. The root layout
 * passes them only to a visitor who chose Spanish while the switch is on, and they apply only on a translated address.
 */
export function ScreenWordsProvider({ words, children }: { words: ScreenWords; children: ReactNode }) {
  const pathname = usePathname();
  return <ScreenWordsContext.Provider value={pathname && isTranslatedPath(pathname) ? words : null}>{children}</ScreenWordsContext.Provider>;
}

/** Puts the screen words in reach of `UiWord` and the shared top bar. With none it adds nothing. */
export function ScreenWordsScope({ children }: { children: ReactNode }) {
  const words = useContext(ScreenWordsContext);
  if (!words) return <>{children}</>;
  return (
    <SharedWordsContext.Provider value={words}>
      <div lang="es" style={{ display: "contents" }}>{children}</div>
    </SharedWordsContext.Provider>
  );
}

"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { SharedWordsContext } from "@/components/i18n/shared-words";
import { isTranslatedPath } from "@/modules/i18n/paths";
import type { UiWords } from "@/lib/ui-words";

/**
 * The account's top bar (#2057): in the chosen language on a translated page and marked English elsewhere. It follows the
 * address, since the layout that draws the bar stays put between pages. In English it adds nothing.
 */
export function ShellWords({ words, children }: { words: { backToEvents: string; comingSoon: string; ui: UiWords } | null; children: ReactNode }) {
  const pathname = usePathname();
  if (!words) return <>{children}</>;
  const translated = isTranslatedPath(pathname ?? "");
  return (
    <SharedWordsContext.Provider value={translated ? words : null}>
      <div lang={translated ? "es" : "en"} style={{ display: "contents" }}>{children}</div>
    </SharedWordsContext.Provider>
  );
}

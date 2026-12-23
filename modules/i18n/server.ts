import "server-only";

import { cache } from "react";
import { cookies } from "next/headers";
import { getPrisma } from "@/lib/prisma";
import { DEFAULT_LANGUAGE, LANGUAGE_COOKIE, toLanguage, type Language } from "@/modules/i18n/translate";

/**
 * The language of a translated page (#2057). `offered` is the platform switch "Spanish pages (draft wording)"; while it
 * is off everyone gets English, whatever their cookie says. A failed read also gives English.
 */
export const getPageLanguage = cache(async (): Promise<{ language: Language; offered: boolean }> => {
  try {
    const row = await getPrisma().platformSettings.findUnique({ where: { id: "platform" }, select: { spanishPagesEnabled: true } });
    if (row?.spanishPagesEnabled !== true) return { language: DEFAULT_LANGUAGE, offered: false };
    return { language: toLanguage((await cookies()).get(LANGUAGE_COOKIE)?.value), offered: true };
  } catch {
    return { language: DEFAULT_LANGUAGE, offered: false };
  }
});

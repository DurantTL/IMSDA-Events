"use client";

import { useMemo, type ReactNode } from "react";
import { notSavedMessage, savedMessage } from "@/components/form-message";
import { useTranslation } from "@/components/i18n/page-language";
import { rich } from "@/components/i18n/rich";
import { messageTemplate } from "@/modules/i18n/translate";
import { SITE_MAYBE_UPDATING_MESSAGE, SITE_UPDATING_MESSAGE } from "@/lib/submit-json";

/**
 * The shared save wording (#1455) in the page's language (#2057). English is exactly `savedMessage` and
 * `notSavedMessage`. A server's reason that has no Spanish line stays English, marked `lang="en"`.
 */
export function useSavingWords() {
  const { language, t, serverText } = useTranslation();
  return useMemo(() => ({
    saved: (extra?: string): ReactNode => (language === "en" ? savedMessage(extra) : extra ? t("common.savedExtra", { extra }) : t("common.saved")),
    notSaved: (reason: string): ReactNode => (language === "en" ? notSavedMessage(reason) : rich(messageTemplate(language, "common.notSaved"), { reason: serverText(reason) })),
    /** The "site is updating" line for an answer that never reached the site (#1263). */
    updating: (message: string) => (message === SITE_UPDATING_MESSAGE ? t("common.siteUpdating") : message === SITE_MAYBE_UPDATING_MESSAGE ? t("common.siteMaybeUpdating") : message),
  }), [language, t, serverText]);
}

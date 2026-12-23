import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/modules/access/password-policy";
import { translator, type Language } from "@/modules/i18n/translate";

/** The password checklist's words in the chosen language, by requirement id (#2057). */
export function passwordLabelsFor(language: Language): Record<string, string> {
  const t = translator(language);
  return {
    length: t("password.length", { count: MIN_PASSWORD_LENGTH }),
    "max-length": t("password.max-length", { count: MAX_PASSWORD_LENGTH }),
    "no-control-characters": t("password.no-control-characters"),
    "not-repetitive": t("password.not-repetitive"),
    "not-sequential": t("password.not-sequential"),
    "not-common": t("password.not-common"),
    "no-personal-info": t("password.no-personal-info"),
  };
}

import Link from "next/link";
import { rich } from "@/components/i18n/rich";
import { messageTemplate, translator, type Language } from "@/modules/i18n/translate";

/**
 * What a verified email means on the registration account (#1176), stated only as far as the code does it:
 * registrations are matched on the verified address (never on a name), nothing else is granted by it, and the
 * profile form below it saves only the account's own reusable details, never a submitted registration.
 */
export function VerifiedEmailExplainer({ email, language = "en" }: { email: string; language?: Language }) {
  const t = translator(language);
  return (
    <section className="attendee-verified" aria-labelledby="profile-verified-heading">
      <h3 id="profile-verified-heading">{t("profile.verified.title")}</h3>
      <p>
        {rich(messageTemplate(language, "profile.verified.intro"), { email: <strong translate="no">{email}</strong> })}
      </p>
      <details className="attendee-verified-more">
        <summary>{t("profile.verified.more")}</summary>
        <ul>
          <li>
            {t("profile.verified.signInAddress")}
          </li>
          <li>
            {t("profile.verified.matching")}
          </li>
          <li>
            {t("profile.verified.access")}
          </li>
          <li>
            {t("profile.verified.prefill")}
          </li>
        </ul>
      </details>
      <p className="attendee-verified-links">
        <Link className="empty-state-link" href="/account/registrations">{t("profile.myRegistrations")}</Link>
        <a className="empty-state-link" href="#profile-security">{t("profile.verified.security")}</a>
        <Link className="empty-state-link" href="/recover-registration">{t("regs.findOtherEmail")}</Link>
      </p>
    </section>
  );
}

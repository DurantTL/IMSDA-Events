import { Link2Off } from "lucide-react";
import Link from "next/link";
import { BrandContactLink } from "@/components/brand-contact-link";
import { loadBranding } from "@/modules/system-admin/branding";
import { BrandLink } from "@/components/brand-link";
import { EnglishContent, PageLanguage } from "@/components/i18n/page-language";
import { getPageLanguage } from "@/modules/i18n/server";
import { translator } from "@/modules/i18n/translate";

export default async function PublicManageNotFound() {
  const branding = await loadBranding();
  const { language } = await getPageLanguage();
  const t = translator(language);
  return (
    <PageLanguage language={language}>
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
        </div>
      </header>
      <section className="public-registration-not-found">
        <span><Link2Off size={32} aria-hidden="true" /></span>
        <p className="public-registration-eyebrow">{t("manage.gone.eyebrow")}</p>
        <h1>{t("manage.gone.title")}</h1>
        <p>
          {t("manage.gone.help")}
        </p>
        <Link className="primary-button" href="/recover-registration">
          {t("manage.gone.recover")}
        </Link>
        <EnglishContent language={language}><BrandContactLink branding={branding} className="public-event-not-found-link" /></EnglishContent>
      </section>
    </main>
    </PageLanguage>
  );
}

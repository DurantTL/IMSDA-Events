import type { Metadata } from "next";
import { BackToEventsLink } from "@/components/back-to-events-link";
import { AttendeeVerifyByAddressForm } from "@/components/attendee-verify-by-address-form";
import { PublicSiteBar } from "@/components/public-site-bar";
import { LanguageSwitch } from "@/components/i18n/language-switch";
import { EnglishContent, PageLanguage } from "@/components/i18n/page-language";
import { getPageLanguage } from "@/modules/i18n/server";
import { translator } from "@/modules/i18n/translate";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = translator((await getPageLanguage()).language);
  return {
    title: t("verify.title"),
    description: t("verify.description"),
    robots: { index: false, follow: false },
  };
}

export default async function VerifyEmailPage() {
  const { language, offered } = await getPageLanguage();
  const t = translator(language);
  return (
    <PageLanguage language={language}>
      <EnglishContent language={language}><PublicSiteBar /></EnglishContent>
      <main className="auth-page">
        <section className="auth-card">
          <BackToEventsLink />
          <LanguageSwitch offered={offered} />
          <div className="auth-heading">
            <h1>{t("verify.title")}</h1>
            <p>{t("verify.intro")}</p>
          </div>
          <AttendeeVerifyByAddressForm />
        </section>
      </main>
    </PageLanguage>
  );
}

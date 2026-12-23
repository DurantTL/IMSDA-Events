import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BackToEventsLink } from "@/components/back-to-events-link";
import { AttendeePasswordResetForm } from "@/components/attendee-password-reset-form";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";
import { loadBranding } from "@/modules/system-admin/branding";
import { PublicSiteBar } from "@/components/public-site-bar";
import { LanguageSwitch } from "@/components/i18n/language-switch";
import { EnglishContent, PageLanguage } from "@/components/i18n/page-language";
import { getPageLanguage } from "@/modules/i18n/server";
import { translator } from "@/modules/i18n/translate";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const branding = await loadBranding();
  const t = translator((await getPageLanguage()).language);
  return {
    title: t("reset.title"),
    description: t("reset.description", { productName: branding.productName }),
    robots: { index: false, follow: false },
  };
}

export default async function AttendeeForgotPasswordPage() {
  if ((await getCurrentAttendee()).account) redirect("/account");
  const { language, offered } = await getPageLanguage();
  const t = translator(language);

  return (
    <PageLanguage language={language}>
      <EnglishContent language={language}><PublicSiteBar hideAccount /></EnglishContent>
      <main className="auth-page">
        <section className="auth-card">
          <BackToEventsLink />
          <LanguageSwitch offered={offered} />
          <div className="auth-heading">
            <p className="eyebrow">{t("signUp.eyebrow")}</p>
            <h1>{t("reset.title")}</h1>
            <p>{t("reset.intro")}</p>
          </div>
          <AttendeePasswordResetForm securityCheck={await securityCheckConfigForPage()} />
        </section>
      </main>
    </PageLanguage>
  );
}

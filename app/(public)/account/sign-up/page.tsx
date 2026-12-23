import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BackToEventsLink } from "@/components/back-to-events-link";
import { AttendeeSignUpForm } from "@/components/attendee-sign-up-form";
import {
  AttendeeGoogleButton,
  attendeeSignInErrorMessage,
} from "@/components/attendee-google-button";
import { isGoogleSignInConfigured } from "@/integrations/oauth/google";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { AccountComingSoonNotice } from "@/components/account-coming-soon-notice";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";
import { signUpInviteKind } from "@/modules/club-imports/invites";
import { PublicSiteBar } from "@/components/public-site-bar";
import Link from "next/link";
import { youthAccountsEnabled } from "@/modules/youth-accounts/gate";
import { LanguageSwitch } from "@/components/i18n/language-switch";
import { EnglishContent, PageLanguage } from "@/components/i18n/page-language";
import { getPageLanguage } from "@/modules/i18n/server";
import { translator } from "@/modules/i18n/translate";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = translator((await getPageLanguage()).language);
  return {
    title: t("signUp.title"),
    description: t("signUp.description"),
    robots: { index: false, follow: false },
  };
}

export default async function AttendeeSignUpPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string | string[];
    invite?: string | string[];
  }>;
}) {
  const attendee = await getCurrentAttendee();
  if (attendee.account) redirect("/account");
  if (attendee.youthHeld) redirect("/account/youth-waiting");

  const parameters = await searchParams;
  const error = typeof parameters.error === "string"
    ? parameters.error
    : undefined;
  const { language, offered } = await getPageLanguage();
  const t = translator(language);
  const errorMessage = attendeeSignInErrorMessage(error, t);
  const googleAvailable = isGoogleSignInConfigured();
  // From a club or Area Coordinator invite email: the person is here to run a club, not to find a registration.
  const invite = signUpInviteKind(parameters.invite);
  const youthOn = !invite && await youthAccountsEnabled();

  return (
    <PageLanguage language={language}>
      <EnglishContent language={language}><PublicSiteBar hideAccount /></EnglishContent>
      <main className="auth-page">
        <section className="auth-card">
          <BackToEventsLink />
          <LanguageSwitch offered={offered} />
          {invite ? (
            <div className="auth-heading">
              <p className="eyebrow">{invite === "area" ? t("signUp.areaInvite") : t("signUp.clubInvite")}</p>
              <h1>{t("signUp.title")}</h1>
              <p>{invite === "area" ? t("signUp.areaInviteIntro") : t("signUp.clubInviteIntro")}</p>
            </div>
          ) : (
            <div className="auth-heading">
              <p className="eyebrow">{t("signUp.eyebrow")}</p>
              <h1>{t("signUp.title")}</h1>
              <p>{t("signUp.intro")}</p>
            </div>
          )}
          {!invite && <AccountComingSoonNotice />}
          {youthOn && <p className="inline-notice" style={{ marginBottom: 12 }}>{t("signUp.adultsOnly")}</p>}
          {errorMessage && <p className="form-error" role="alert">{errorMessage}</p>}
          {googleAvailable && (
            <>
              {/* Above the form on purpose: it is the shorter path, and it needs
                * no password and no emailed code at all. */}
              <AttendeeGoogleButton label={t("common.google.continue")} />
              <p className="auth-divider"><span>{t("signUp.orPassword")}</span></p>
            </>
          )}
          <AttendeeSignUpForm invited={Boolean(invite)} securityCheck={await securityCheckConfigForPage()} />
          {youthOn && (
            <p><Link className="secondary-button full-button" href="/account/youth-join">{t("signUp.youthJoin")}</Link></p>
          )}
        </section>
      </main>
    </PageLanguage>
  );
}

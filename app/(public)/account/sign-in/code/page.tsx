import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Mail } from "lucide-react";
import { AttendeeSignOutButton } from "@/components/attendee-sign-out-button";
import { BackToEventsLink } from "@/components/back-to-events-link";
import { SignInCodeForm } from "@/components/sign-in-code-form";
import styles from "@/components/sign-in-code-form.module.css";
import { SIGN_IN_CODE_LIFETIME_MINUTES } from "@/modules/attendee-accounts/codes";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import {
  attendeeReturnDestination,
  attendeeSignInPathFor,
  twoStepPathFor,
} from "@/modules/attendee-accounts/return-destination";
import { hasPendingAttendeeSignInCode } from "@/modules/attendee-accounts/sign-in-code-service";
import { accountNeedsSignInStep } from "@/modules/attendee-accounts/sign-in-gate";
import { PublicSiteBar } from "@/components/public-site-bar";
import { LanguageSwitch } from "@/components/i18n/language-switch";
import { EnglishContent, PageLanguage } from "@/components/i18n/page-language";
import { getPageLanguage } from "@/modules/i18n/server";
import { messageTemplate, translator } from "@/modules/i18n/translate";
import { rich } from "@/components/i18n/rich";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = translator((await getPageLanguage()).language);
  return {
    title: t("code.title"),
    robots: { index: false, follow: false, nocache: true },
  };
}

/**
 * Step 2 of 2 of sign-in for a club role that has not set up two-step sign-in (#1410). It sits outside the
 * account portal layout, so it is reachable while the code is owed, and it never sends on GET: the code was
 * sent by the sign-in itself, and "Send a new code" is a separate request.
 */
export default async function SignInCodePage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next: rawNext } = await searchParams;
  const next = attendeeReturnDestination(typeof rawNext === "string" ? rawNext : undefined, "");
  const { account, via, sessionId } = await getCurrentAttendee();
  if (!account) redirect(attendeeSignInPathFor(next));
  if (via !== "attendee" || !sessionId) redirect("/account");
  const step = await accountNeedsSignInStep(account.id, sessionId);
  if (step === "OK") redirect(next || "/account");
  if (step === "VERIFY") redirect(twoStepPathFor(next));
  const codeAlreadySent = await hasPendingAttendeeSignInCode(account.id, sessionId);
  const { language, offered } = await getPageLanguage();
  const t = translator(language);
  const email = <strong>{account.verifiedEmail}</strong>;

  return (
    <PageLanguage language={language}>
      <EnglishContent language={language}><PublicSiteBar hideAccount /></EnglishContent>
      <main className="auth-page">
        <section className="auth-card">
          <BackToEventsLink />
          <LanguageSwitch offered={offered} />
          <div className="auth-heading">
            <span className={styles.icon}><Mail size={22} aria-hidden="true" /></span>
            <p className="eyebrow">{t("code.step")}</p>
            <h1>{t("code.title")}</h1>
            <p>
              {codeAlreadySent
                ? rich(messageTemplate(language, "code.sent"), { email, minutes: SIGN_IN_CODE_LIFETIME_MINUTES })
                : rich(messageTemplate(language, "code.willSend"), { email })}
            </p>
          </div>
          <SignInCodeForm
            next={next || "/account"}
            setupPath={twoStepPathFor(next)}
            codeAlreadySent={codeAlreadySent}
          />
          <div className={styles.links}>
            <AttendeeSignOutButton className={styles.linkButton} label={t("code.useDifferentEmail")} busyLabel={t("code.signingOut")} />
          </div>
        </section>
      </main>
    </PageLanguage>
  );
}

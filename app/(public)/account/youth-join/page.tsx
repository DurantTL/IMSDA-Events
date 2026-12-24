import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AttendeeSignUpForm } from "@/components/attendee-sign-up-form";
import { BackToEventsLink } from "@/components/back-to-events-link";
import { PublicSiteBar } from "@/components/public-site-bar";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";
import { youthAccountsEnabled } from "@/modules/youth-accounts/gate";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Create your youth account", robots: { index: false, follow: false } };

export default async function YouthJoinPage() {
  if (!(await youthAccountsEnabled())) notFound();
  const attendee = await getCurrentAttendee();
  if (attendee.account) redirect("/account");
  if (attendee.youthHeld) redirect("/account/youth-waiting");

  return (
    <>
      <PublicSiteBar hideAccount />
      <main className="auth-page">
        <section className="auth-card">
          <BackToEventsLink />
          <div className="auth-heading">
            <p className="eyebrow">Youth account</p>
            <h1>Create your account</h1>
            <p>For Pathfinders and TLTs aged 13 to 17. You need the code from your club director and your parent&apos;s email address.</p>
          </div>
          <AttendeeSignUpForm youth securityCheck={await securityCheckConfigForPage()} />
        </section>
      </main>
    </>
  );
}

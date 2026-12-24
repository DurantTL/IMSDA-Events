import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AttendeeSignOutButton } from "@/components/attendee-sign-out-button";
import { BackToEventsLink } from "@/components/back-to-events-link";
import { PublicSiteBar } from "@/components/public-site-bar";
import styles from "@/components/youth-account.module.css";
import { YouthWaitingActions } from "@/components/youth-waiting-actions";
import { getYouthHold } from "@/modules/youth-accounts/hold";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Waiting for your parent", robots: { index: false, follow: false } };

/** The only page a youth account can use until a parent approves it, and after it is switched off. */
export default async function YouthWaitingPage() {
  const hold = await getYouthHold();
  if (!hold) redirect("/account");

  return (
    <>
      <PublicSiteBar hideAccount />
      <main className="auth-page">
        <section className="auth-card">
          <BackToEventsLink />
          <div className="auth-heading">
            <p className="eyebrow">Youth account</p>
            <h1>{hold.state === "WAITING" ? "Waiting for your parent" : "Your account is off"}</h1>
            <p>
              {hold.state === "WAITING"
                ? "We emailed your parent a link. Your account works as soon as they approve it."
                : "You can't use this account right now. Your club director can ask your parent to approve it again."}
            </p>
          </div>
          {hold.state === "WAITING" && <YouthWaitingActions parentEmail={hold.parentEmail} />}
          <p className={styles.after}><AttendeeSignOutButton className="secondary-button full-button" /></p>
        </section>
      </main>
    </>
  );
}

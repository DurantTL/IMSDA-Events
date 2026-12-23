import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, GraduationCap } from "lucide-react";
import { InstructorInviteAccept } from "@/components/instructor-invite-accept";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSecondStep } from "@/modules/attendee-accounts/portal-second-step";
import { STERLING_TRACK_WARNING_MESSAGE, STERLING_WARNING_MESSAGE } from "@/modules/honors/instructor-domain";
import { listInstructorClasses, listInstructorEmailPreferences, listInstructorInvitesForAccount } from "@/modules/honors/instructor-repository";
import { InstructorClassEmailChoice } from "@/components/instructor-class-email-choice";
import { AccountPageBanner } from "@/components/account-page-banner";
import styles from "./instructor.module.css";
import { YOUTH_SOCIAL_MESSAGE } from "@/modules/youth-accounts/social";

export const metadata: Metadata = { title: "Your classes", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * An instructor's own classes and training tracks (#833). Names only here; a
 * roster opens from its own page, and only for a class the account was
 * assigned. Only the person themselves, never a staff member switched into the
 * account.
 */
export default async function InstructorClassesPage() {
  await requireAttendeeSecondStep();
  const { account, via } = await getCurrentAttendee();
  if (!account) redirect("/account/sign-in");
  if (via !== "attendee") redirect("/account");
  if (account.minorYouth) {
    return (
      <>
        <AccountPageBanner title="Your classes" context="Teaching" />
        <div className="account-page-body">
          <section className="public-manage-card"><p>{YOUTH_SOCIAL_MESSAGE}</p></section>
        </div>
      </>
    );
  }
  const [invites, { classes, tracks, sterlingCurrent }, emailPreferences] = await Promise.all([
    listInstructorInvitesForAccount(account.verifiedEmail),
    listInstructorClasses(account.id),
    listInstructorEmailPreferences(account.id),
  ]);

  return (
    <>
      <AccountPageBanner title="Your classes" context="Teaching" />
      <div className="account-page-body">
        {invites.length > 0 && <InstructorInviteAccept invites={invites} />}
        <section className="public-manage-card">
          {classes.length === 0 && tracks.length === 0 ? (
            <p className="public-manage-empty"><GraduationCap size={17} aria-hidden="true" /> You aren&apos;t teaching any classes yet. Conference staff invite instructors by email.</p>
          ) : (
            <>
              {sterlingCurrent === false && <div className="inline-notice error" role="status">{classes.length > 0 ? STERLING_WARNING_MESSAGE : STERLING_TRACK_WARNING_MESSAGE}</div>}
              <ul className={`public-manage-club-list ${styles.list}`}>
                {classes.map((item) => (
                  <li key={item.offeringId}>
                    <Link href={`/account/instructor/${encodeURIComponent(item.offeringId)}`}>
                      <span>
                        <strong translate="no">{item.honorName}</strong>
                        <small>{[item.eventName, item.session, item.room && `Room ${item.room}`].filter(Boolean).join(" · ")}{item.editable ? "" : " · roster closed"}</small>
                      </span>
                      <ArrowRight size={15} aria-hidden="true" />
                    </Link>
                  </li>
                ))}
                {tracks.map((item) => (
                  <li key={item.trackId}>
                    <Link href={`/account/instructor/tracks/${encodeURIComponent(item.trackId)}`}>
                      <span>
                        <strong translate="no">{item.name}</strong>
                        <small>{`${item.eventName} · Training track${item.open ? "" : " · roster closed"}`}</small>
                      </span>
                      <ArrowRight size={15} aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        {emailPreferences.length > 0 && <InstructorClassEmailChoice preferences={emailPreferences} />}
      </div>
    </>
  );
}

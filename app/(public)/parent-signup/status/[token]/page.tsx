import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { ParentSignupForm } from "@/components/parent-signup-form";
import styles from "@/components/parent-signup.module.css";
import { EVENT_ARCHIVED_SELF_SERVICE_MESSAGE } from "@/modules/events/archived-read-only";
import { ParentSignupError } from "@/modules/parent-signups/errors";
import { resolveParentStatus } from "@/modules/parent-signups/public";
import { signupStatusLabels, signupStatusTones } from "@/modules/parent-signups/domain";
import { checkParentSignupRateLimit } from "@/modules/rate-limit/service";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed or leaked through a referrer.
export const metadata: Metadata = {
  title: "Your sign-up",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default async function ParentSignupStatusPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const requestLike = new Request("http://parent-signup.invalid/", { headers: await headers() });
  const rateLimit = await checkParentSignupRateLimit(requestLike, token, "read");
  if (!rateLimit.allowed) {
    return (
      <main className="public-registration-page public-manage-page">
        <section className="public-registration-not-found">
          <p className="public-registration-eyebrow">Please wait</p>
          <h1>Too many attempts</h1>
          <p>Try this link again in a few minutes.</p>
        </section>
      </main>
    );
  }
  const view = await resolveParentStatus(token).catch((error: unknown) => {
    if (error instanceof ParentSignupError && error.code === "UNAVAILABLE") return null;
    throw error;
  });
  if (!view) notFound();

  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <span className="public-registration-secure">
            <LockKeyhole size={15} aria-hidden="true" />
            Private link
          </span>
        </div>
      </header>
      <section className="public-registration-hero public-manage-hero">
        <div>
          <p className="public-registration-eyebrow" translate="no">{view.clubName}</p>
          <h1>{view.eventName}</h1>
          <p><span className={`status-chip ${signupStatusTones[view.status]} ${styles.heroChip}`}>{signupStatusLabels[view.status]}</span></p>
          {view.status === "PENDING" && !view.approvedBefore && <p>The director hasn&apos;t approved this yet.</p>}
          {view.status === "PENDING" && view.approvedBefore && <p>{view.attendance === "GOING" ? "Your child is still signed up for this event. What was approved before stays as it is until the director approves your change." : "Your change is waiting for the director."}</p>}
          {view.status === "APPROVED" && <p>The director approved your sign-up.</p>}
          {view.status === "DECLINED" && <p>{view.attendance === "GOING" ? "This sign-up was not approved. Your child is still signed up for this event, with what was approved before." : "This sign-up was not approved, and it did not add your child to the event, or your child was taken off."} Contact your club&apos;s director with any questions.</p>}
          {view.status === "DECLINED" && view.declineReason && <p>Reason: {view.declineReason}</p>}
        </div>
      </section>
      <div className="public-manage-layout club-form-public">
        {view.status !== "DECLINED" && view.leftOutClasses.length > 0 && (
          <p className="inline-notice warning">
            Not added to your child&apos;s classes: <span translate="no">{view.leftOutClasses.join(", ")}</span>. Contact your club&apos;s director with any questions.
          </p>
        )}
        {view.editable ? (
          <ParentSignupForm
            classes={view.classes}
            definition={view.definition}
            invited={view.invited}
            mode="edit"
            needsBirthDate={view.needsBirthDate}
            revision={view.values.revision}
            token={token}
            values={{ ...view.values }}
          />
        ) : (
          <p className="public-manage-empty">{view.archived ? EVENT_ARCHIVED_SELF_SERVICE_MESSAGE : "This event has ended, so the sign-up can no longer be changed."}</p>
        )}
      </div>
    </main>
  );
}

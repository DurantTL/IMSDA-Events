import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { AccountPageBanner } from "@/components/account-page-banner";
import { formatPersonName } from "@/lib/person-name";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSecondStep } from "@/modules/attendee-accounts/portal-second-step";
import { HonorInstructorError, getInstructorTrackRoster } from "@/modules/honors/instructor-repository";

export const metadata: Metadata = { title: "Your track", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * One training track for the instructor it was assigned to: who picked it, name and club only. There is nothing to
 * mark. A track that isn't theirs is a 404 exactly like one that doesn't exist.
 */
export default async function InstructorTrackPage({ params }: { params: Promise<{ trackId: string }> }) {
  await requireAttendeeSecondStep();
  const { account, via } = await getCurrentAttendee();
  if (!account) redirect("/account/sign-in");
  if (via !== "attendee") redirect("/account");
  const { trackId } = await params;
  let view;
  try {
    view = await getInstructorTrackRoster(account.id, trackId);
  } catch (error) {
    if (error instanceof HonorInstructorError && error.code === "NOT_ASSIGNED") notFound();
    if (error instanceof HonorInstructorError && error.code === "ROSTER_CLOSED") {
      return (
        <>
          <AccountPageBanner title="Track roster" context="Teaching" />
          <div className="account-page-body">
            <p><Link href="/account/instructor">Back to your classes</Link></p>
            <section className="public-manage-card"><p className="public-manage-empty">{error.message}</p></section>
          </div>
        </>
      );
    }
    throw error;
  }

  return (
    <>
      <AccountPageBanner title={<span translate="no">{view.name}</span>} context={`${view.eventName} · Training track`} />
      <div className="account-page-body">
        <p><Link href="/account/instructor">Back to your classes</Link></p>
        {view.sterlingWarning && <div className="inline-notice error" role="status"><ShieldAlert size={17} aria-hidden="true" /> {view.sterlingWarning}</div>}
        <section className="public-manage-card" aria-labelledby="track-roster-heading">
          <div className="public-manage-card-heading">
            <h2 id="track-roster-heading">People in this track ({view.rows.length})</h2>
          </div>
          {view.rows.length === 0 ? (
            <p className="public-manage-empty">Nobody has registered for this track yet.</p>
          ) : (
            <ul className="public-manage-club-list">
              {view.rows.map((row) => (
                <li key={row.key}>
                  <span>
                    <strong translate="no">{formatPersonName(row)}</strong>
                    <small translate="no">{row.clubName}</small>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}

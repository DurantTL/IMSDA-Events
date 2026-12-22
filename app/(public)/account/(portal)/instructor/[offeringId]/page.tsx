import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { InstructorClassFacts, InstructorHonorInfo } from "@/components/instructor-class-info";
import { InstructorRoster } from "@/components/instructor-roster";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { requireAttendeeSecondStep } from "@/modules/attendee-accounts/portal-second-step";
import { HonorInstructorError, getInstructorClassInfo, getInstructorRoster } from "@/modules/honors/instructor-repository";
import { AccountPageBanner } from "@/components/account-page-banner";

export const metadata: Metadata = { title: "Class roster", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * One class for the instructor it was assigned to (#833): the class's limits, its
 * roster (name and club only) and the honor's requirements. A class that isn't theirs is a 404 exactly like one that doesn't exist.
 * Without a current Sterling Volunteers check the page shows a warning above the
 * same roster (#896); it never hides it.
 */
export default async function InstructorRosterPage({ params }: { params: Promise<{ offeringId: string }> }) {
  await requireAttendeeSecondStep();
  const { account, via } = await getCurrentAttendee();
  if (!account) redirect("/account/sign-in");
  if (via !== "attendee") redirect("/account");
  const { offeringId } = await params;
  let view;
  let info;
  try {
    view = await getInstructorRoster(account.id, offeringId);
    info = await getInstructorClassInfo(account.id, offeringId);
  } catch (error) {
    if (error instanceof HonorInstructorError && error.code === "NOT_ASSIGNED") notFound();
    if (error instanceof HonorInstructorError && error.code === "ROSTER_CLOSED") {
      return (
        <>
          <AccountPageBanner title="Class roster" context="Honors Weekend" />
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
      <AccountPageBanner title={<span translate="no">{view.header.honorName}</span>} context={`${view.header.eventName} · ${view.header.session}`}>
        {view.header.room && <p>Room {view.header.room}</p>}
      </AccountPageBanner>
      <div className="account-page-body">
        <p><Link href="/account/instructor">Back to your classes</Link></p>
        {view.sterlingWarning && <div className="inline-notice error" role="status"><ShieldAlert size={17} aria-hidden="true" /> {view.sterlingWarning}</div>}
        <InstructorClassFacts info={info} enrolled={view.rows.length} />
        <InstructorRoster
          editable={view.header.editable}
          editDeadline={view.header.editDeadline}
          notOpenYet={view.header.notOpenYet}
          initialRows={view.rows}
          offeringId={view.header.offeringId}
        />
        <InstructorHonorInfo honors={info.honors} />
      </div>
    </>
  );
}

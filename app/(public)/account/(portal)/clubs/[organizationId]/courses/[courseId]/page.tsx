import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubCourseLinks } from "@/components/club-course-links";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { canManageClubCourses } from "@/modules/training-courses/domain";
import { loadClubCourseBoard } from "@/modules/training-courses/repository";

export const metadata: Metadata = { title: "Give a course" };
export const dynamic = "force-dynamic";

/**
 * Giving one course and following it (#493). Only the club's own director and deputy, signed in as themselves: staff
 * (acting as the director or not), registrars, reporters, other clubs and Area Coordinators get "not found", as does a
 * club with courses off.
 */
export default async function ClubCoursePage({ params }: { params: Promise<{ organizationId: string; courseId: string }> }) {
  const { organizationId, courseId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (access.actor.kind !== "ATTENDEE" || !canManageClubCourses(access.capabilities)) notFound();
  const board = await loadClubCourseBoard(organizationId, courseId);
  if (!board) notFound();
  return (
    <>
      <BackLink href={`/account/clubs/${organizationId}/courses`}>Back to courses</BackLink>
      <section aria-labelledby="course-title" className="public-manage-card">
        <div className="public-manage-card-heading">
          <h2 id="course-title">{board.course.title}</h2>
        </div>
        <p className="quiet-copy">
          Make a private link for one adult or staff member. It opens without signing in and never shows their name. Only your
          club&apos;s director and deputy can see progress.
        </p>
        <ClubCourseLinks board={board} organizationId={organizationId} />
      </section>
    </>
  );
}

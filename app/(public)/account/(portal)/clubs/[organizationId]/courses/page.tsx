import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Award, Link2 } from "lucide-react";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import styles from "@/components/club-quizzes.module.css";
import { conferenceToday } from "@/modules/club-calendar/domain";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { quizPlural } from "@/modules/club-quizzes/domain";
import { canManageClubCourses, completionText } from "@/modules/training-courses/domain";
import { loadClubCourseCompletions, loadPublishedCourses } from "@/modules/training-courses/repository";

export const metadata: Metadata = { title: "Volunteer courses" };
export const dynamic = "force-dynamic";

/**
 * The optional courses page (#493): the conference's published courses, and who has passed. Only the club's director and
 * deputy, while the club has courses switched on; anyone else, and a club that has not, gets "not found". Staff acting as
 * the director see the course list but nobody's name, progress or passes.
 */
export default async function ClubCoursesPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!canManageClubCourses(access.capabilities)) notFound();
  const courses = await loadPublishedCourses(organizationId);
  if (!courses) notFound();
  const leader = access.actor.kind === "ATTENDEE";
  const completions = leader ? await loadClubCourseCompletions(organizationId) : [];
  const today = conferenceToday(new Date());
  const base = `/account/clubs/${organizationId}`;
  return (
    <>
      <BackLink href={`${base}/tools`}>Back to Club tools</BackLink>
      <section aria-labelledby="courses-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <h2 id="courses-heading">Volunteer courses</h2>
        </div>
        <p className="quiet-copy">
          Courses written by the conference for your adults and staff. Give one to a person by private link; they read it and
          pass a short quiz without signing in. A pass is a record only: it does not change a Sterling Volunteers or background
          check date and sends no reminder. Only your club&apos;s director and deputy can give courses and see progress. You can
          turn this off in <a href={`${base}/club-info#club-optional-features`}>Club settings</a>; the records are kept.
        </p>
        <section aria-labelledby="courses-list-heading" className={styles.section}>
          <h3 className={styles.sectionTitle} id="courses-list-heading">{`Courses (${courses.length})`}</h3>
          {courses.length === 0
            ? <p className="inline-notice">The conference has not published a course yet. It will show here when they do; ask the conference office if you were expecting one.</p>
            : (
              <ul className={styles.list}>
                {courses.map((course) => (
                  <li className={styles.card} key={course.id}>
                    <h4 className={styles.cardTitle}>{course.title}</h4>
                    <p className={styles.meta}>{`${quizPlural(course.lessonCount, "lesson")}. ${quizPlural(course.questionCount, "question")}. Pass mark ${course.passPercent}%. ${course.validMonths === null ? "Does not expire" : `Valid for ${quizPlural(course.validMonths, "month")}`}.`}</p>
                    {leader ? (
                      <div className={styles.actions}>
                        <Link className="primary-button" href={`${base}/courses/${encodeURIComponent(course.id)}`}>
                          <Link2 aria-hidden="true" size={16} /> Give and follow<span className="sr-only">{` ${course.title}`}</span>
                        </Link>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
        </section>
        {leader ? (
          <section aria-labelledby="courses-passed-heading" className={styles.section}>
            <h3 className={styles.sectionTitle} id="courses-passed-heading">{`Passed (${completions.length})`}</h3>
            {completions.length === 0
              ? <p className="inline-notice">Nobody has passed a course yet. Choose Give and follow on a course to send someone their link.</p>
              : (
                <ul className={styles.list}>
                  {completions.map((completion) => (
                    <li className={styles.card} key={completion.id}>
                      <h4 className={styles.cardTitle} translate="no">{completion.person}</h4>
                      <p className={styles.meta}>{`${completion.courseTitle}. ${completionText(completion, today)}`}</p>
                      <div className={styles.actions}>
                        <Link className="secondary-button" href={`${base}/courses/certificates/${encodeURIComponent(completion.id)}`}>
                          <Award aria-hidden="true" size={16} /> Certificate<span className="sr-only">{` for ${completion.courseTitle}, ${completion.person}`}</span>
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
          </section>
        ) : <p className="inline-notice">Only the club&apos;s own director or deputy can give courses and see who passed. Ask them to open this page.</p>}
      </section>
    </>
  );
}

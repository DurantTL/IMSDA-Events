"use client";

import { ConferencePublishCard } from "@/components/conference-publish-card";
import { quizPlural } from "@/modules/club-quizzes/domain";
import type { CourseSummary } from "@/modules/training-courses/conference";
import styles from "./club-quizzes.module.css";

/** The conference's training courses (#493): publish or hide, edit and delete. */
export function ConferenceCourses({ courses }: { courses: CourseSummary[] }) {
  return (
    <section aria-labelledby="conference-courses-heading" className={styles.section}>
      <h2 className={styles.sectionTitle} id="conference-courses-heading" tabIndex={-1}>{`Courses (${courses.length})`}</h2>
      {courses.length === 0
        ? <p className="inline-notice">No courses yet. Choose New course to write the first one, then publish it for clubs.</p>
        : (
          <ul className={styles.list}>
            {courses.map((course) => (
              <ConferencePublishCard
                deleteLabel="Delete course"
                deleteWarning="This deletes the course and every club's links to it. Courses people already passed stay on record. To only hide it from clubs, unpublish it instead."
                editHref={`/admin/club-courses/${encodeURIComponent(course.id)}`}
                headingId="conference-courses-heading"
                id={course.id}
                key={course.id}
                meta={`${quizPlural(course.lessonCount, "lesson")}. ${quizPlural(course.questionCount, "question")}. Pass mark ${course.passPercent}%. ${course.validMonths === null ? "Does not expire" : `Valid for ${quizPlural(course.validMonths, "month")}`}.`}
                published={course.published}
                title={course.title}
                url={`/api/admin/club-courses/${encodeURIComponent(course.id)}`}
              />
            ))}
          </ul>
        )}
    </section>
  );
}

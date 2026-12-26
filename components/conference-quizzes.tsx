"use client";

import { ConferencePublishCard } from "@/components/conference-publish-card";
import { quizPlural, timeLimitLabel } from "@/modules/club-quizzes/domain";
import type { ConferenceQuizSummary } from "@/modules/club-quizzes/conference";
import styles from "./club-quizzes.module.css";

/** The conference's quizzes (#1702): publish or hide, edit and delete. No club's links or results are ever shown here. */
export function ConferenceQuizzes({ quizzes }: { quizzes: ConferenceQuizSummary[] }) {
  return (
    <section aria-labelledby="conference-quizzes-heading" className={styles.section}>
      <h2 className={styles.sectionTitle} id="conference-quizzes-heading" tabIndex={-1}>{`Quizzes (${quizzes.length})`}</h2>
      {quizzes.length === 0
        ? <p className="inline-notice">No conference quizzes yet. Choose New quiz to write the first one, then publish it for clubs.</p>
        : (
          <ul className={styles.list}>
            {quizzes.map((quiz) => (
              <ConferencePublishCard
                deleteLabel="Delete quiz"
                deleteWarning="This deletes the quiz and its questions, and every club's links and results for it. To only hide it from clubs, unpublish it instead."
                editHref={`/admin/club-quizzes/${encodeURIComponent(quiz.id)}`}
                headingId="conference-quizzes-heading"
                id={quiz.id}
                key={quiz.id}
                meta={`${quizPlural(quiz.questionCount, "question")}. ${timeLimitLabel(quiz.timeLimitMinutes)}.`}
                published={quiz.published}
                title={quiz.title}
                url={`/api/admin/club-quizzes/${encodeURIComponent(quiz.id)}`}
              />
            ))}
          </ul>
        )}
    </section>
  );
}

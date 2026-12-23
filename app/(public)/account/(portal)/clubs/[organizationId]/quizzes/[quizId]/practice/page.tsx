import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubQuizPracticeRun } from "@/components/club-quiz-practice";
import { loadClubQuizForPractice } from "@/modules/club-quizzes/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Practice quiz" };
export const dynamic = "force-dynamic";

/**
 * Practice a quiz (#1702). The club's director and deputy only, for this club's own quiz, while the club has quizzes
 * switched on; otherwise "not found". The page is sent the questions and choices but never the right answers: the server
 * scores the run. Nothing is saved and nothing counts toward any result.
 */
export default async function PracticeClubQuizPage({ params }: { params: Promise<{ organizationId: string; quizId: string }> }) {
  const { organizationId, quizId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const quiz = await loadClubQuizForPractice(organizationId, quizId, access.capabilities);
  if (!quiz) notFound();
  return (
    <>
      <BackLink href={`/account/clubs/${organizationId}/quizzes`}>Back to quizzes</BackLink>
      <section aria-labelledby="practice-quiz-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <h2 id="practice-quiz-heading">{`Practice: ${quiz.title}`}</h2>
        </div>
        <ClubQuizPracticeRun organizationId={organizationId} quiz={quiz} />
      </section>
    </>
  );
}

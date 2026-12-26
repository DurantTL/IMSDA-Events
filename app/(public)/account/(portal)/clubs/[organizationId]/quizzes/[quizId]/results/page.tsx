import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubQuizResults } from "@/components/club-quiz-results";
import { loadClubQuizShareBoard } from "@/modules/club-quizzes/share";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Quiz links and results" };
export const dynamic = "force-dynamic";

/**
 * A quiz's share links and results (#1702). Only the club's own director and deputy, signed in as themselves: staff
 * (acting as the director or not), registrars, reporters, other clubs and Area Coordinators get "not found", as does a
 * club with quizzes off.
 */
export default async function ClubQuizResultsPage({ params }: { params: Promise<{ organizationId: string; quizId: string }> }) {
  const { organizationId, quizId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (access.actor.kind !== "ATTENDEE" || !access.capabilities.editProfile) notFound();
  const board = await loadClubQuizShareBoard(organizationId, quizId);
  if (!board) notFound();
  return (
    <>
      <BackLink href={`/account/clubs/${organizationId}/quizzes`}>Back to quizzes</BackLink>
      <section aria-labelledby="quiz-results-title" className="public-manage-card">
        <div className="public-manage-card-heading">
          <h2 id="quiz-results-title">{`Links and results: ${board.quiz.title}`}</h2>
        </div>
        <p className="quiet-copy">
          Make a link for one person or unit. It opens without signing in, never shows a person&apos;s name, and counts one try.
          Only your club&apos;s director and deputy can see the results.
        </p>
        <ClubQuizResults board={board} organizationId={organizationId} />
      </section>
    </>
  );
}

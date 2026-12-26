import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubQuizEditor } from "@/components/club-quiz-editor";
import { loadClubQuizForEdit } from "@/modules/club-quizzes/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Edit quiz" };
export const dynamic = "force-dynamic";

/** Change a quiz (#1702). The club's director and deputy only, only for this club's own quiz, and only while the club has quizzes switched on; otherwise "not found". */
export default async function EditClubQuizPage({ params }: { params: Promise<{ organizationId: string; quizId: string }> }) {
  const { organizationId, quizId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const quiz = await loadClubQuizForEdit(organizationId, quizId, access.capabilities);
  if (!quiz) notFound();
  return (
    <>
      <BackLink href={`/account/clubs/${organizationId}/quizzes`}>Back to quizzes</BackLink>
      <section aria-labelledby="edit-quiz-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <h2 id="edit-quiz-heading">Edit quiz</h2>
        </div>
        <p className="quiet-copy">Changing a quiz changes it for the next practice run or link. Results already saved keep their scores.</p>
        <ClubQuizEditor organizationId={organizationId} quiz={quiz} />
      </section>
    </>
  );
}

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubQuizEditor } from "@/components/club-quiz-editor";
import { clubQuizzesAvailable } from "@/modules/club-quizzes/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "New quiz" };
export const dynamic = "force-dynamic";

/** Write a new quiz (#1702). The club's director and deputy only, and only while the club has quizzes switched on; otherwise "not found". */
export default async function NewClubQuizPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!(await clubQuizzesAvailable(organizationId, access.capabilities))) notFound();
  return (
    <>
      <BackLink href={`/account/clubs/${organizationId}/quizzes`}>Back to quizzes</BackLink>
      <section aria-labelledby="new-quiz-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <h2 id="new-quiz-heading">New quiz</h2>
        </div>
        <p className="quiet-copy">Write each question and its choices in your own words, mark the right answer, and save.</p>
        <ClubQuizEditor organizationId={organizationId} quiz={null} />
      </section>
    </>
  );
}

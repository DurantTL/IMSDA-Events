import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubQuizzes } from "@/components/club-quizzes";
import { loadClubQuizzes } from "@/modules/club-quizzes/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Quizzes" };
export const dynamic = "force-dynamic";

/**
 * The optional quizzes page (#1702): the club's multiple-choice quizzes, to write, change, delete and practice. Only the
 * club's director and deputy (and staff acting as the director), and only while the club has switched quizzes on in Club
 * settings; anyone else, and a club that has not, gets "not found".
 */
export default async function ClubQuizzesPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const list = await loadClubQuizzes(organizationId, access.capabilities);
  if (!list) notFound();
  const base = `/account/clubs/${organizationId}`;
  return (
    <>
      <BackLink href={`${base}/tools`}>Back to Club tools</BackLink>
      <section aria-labelledby="quizzes-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <h2 id="quizzes-heading">Quizzes</h2>
        </div>
        <p className="quiet-copy">
          Write multiple-choice quizzes in your own words, with an optional time limit, and practice them here. A practice run is
          not saved. A quiz sent by link to a person or unit saves their score for your director and deputy. Nothing counts toward
          the Pathfinder Bible Experience. Only your club&apos;s director and deputy can use this page. You can turn it off in{" "}
          <a href={`${base}/club-info#club-optional-features`}>Club settings</a>; your quizzes are kept.
        </p>
        <ClubQuizzes canShare={access.actor.kind === "ATTENDEE"} list={list} organizationId={organizationId} />
      </section>
    </>
  );
}

import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ClubQuizEditor } from "@/components/club-quiz-editor";
import { loadConferenceQuizForEdit } from "@/modules/club-quizzes/conference";
import { AdminPageHeader } from "@/components/admin-page-header";
import { StaffPageHeader } from "@/components/staff-page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";

export const metadata: Metadata = { title: "Edit conference quiz" };
export const dynamic = "force-dynamic";

/** Change a conference quiz (#1702). */
export default async function EditConferenceQuizPage({ params }: { params: Promise<{ quizId: string }> }) {
  const { quizId } = await params;
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const quiz = await loadConferenceQuizForEdit(quizId);
  if (!quiz) notFound();

  return (
    <section className="page-stack">
      <AdminPageHeader path={`/admin/club-quizzes/${quizId}`} />
      <StaffPageHeader description="A saved change shows for clubs at once if the quiz is published. Results already saved keep their scores." />
      <section className="panel">
        <ClubQuizEditor organizationId={null} quiz={quiz} />
      </section>
    </section>
  );
}

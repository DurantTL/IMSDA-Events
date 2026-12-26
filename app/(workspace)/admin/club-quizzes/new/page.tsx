import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ClubQuizEditor } from "@/components/club-quiz-editor";
import { AdminPageHeader } from "@/components/admin-page-header";
import { StaffPageHeader } from "@/components/staff-page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";

export const metadata: Metadata = { title: "New conference quiz" };
export const dynamic = "force-dynamic";

/** Write a conference quiz (#1702). It starts as a draft. */
export default async function NewConferenceQuizPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");

  return (
    <section className="page-stack">
      <AdminPageHeader path="/admin/club-quizzes/new" />
      <StaffPageHeader description="Write each question and its choices, mark the right answer, and save. Clubs see it after you publish it." />
      <section className="panel">
        <ClubQuizEditor organizationId={null} quiz={null} />
      </section>
    </section>
  );
}

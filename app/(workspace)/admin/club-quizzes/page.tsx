import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Plus } from "lucide-react";
import { ConferenceQuizzes } from "@/components/conference-quizzes";
import { listConferenceQuizzes } from "@/modules/club-quizzes/conference";
import { AdminPageHeader } from "@/components/admin-page-header";
import { StaffPageHeader } from "@/components/staff-page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";

export const metadata: Metadata = { title: "Club quizzes" };
export const dynamic = "force-dynamic";

/** The conference's own club quizzes (#1702): system administrators and Clubs Administrators. No club's links or results are read here. */
export default async function ConferenceQuizzesPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const quizzes = await listConferenceQuizzes();

  return (
    <section className="page-stack">
      <AdminPageHeader path="/admin/club-quizzes" />
      <StaffPageHeader
        description="Quizzes the conference writes for clubs. A published quiz appears for every club that has turned Quizzes on; each club's links and results stay with that club."
        primary={<Link className="primary-button" href="/admin/club-quizzes/new"><Plus aria-hidden="true" size={14} /> New quiz</Link>}
      />
      <section className="panel">
        <ConferenceQuizzes quizzes={quizzes} />
      </section>
    </section>
  );
}

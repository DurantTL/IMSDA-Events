import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Plus } from "lucide-react";
import { ConferenceCourses } from "@/components/conference-courses";
import { listCourses } from "@/modules/training-courses/conference";
import { AdminPageHeader } from "@/components/admin-page-header";
import { StaffPageHeader } from "@/components/staff-page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";

export const metadata: Metadata = { title: "Training courses" };
export const dynamic = "force-dynamic";

/** The conference's training courses (#493): system administrators and Clubs Administrators. No club's links or progress are read here. */
export default async function ConferenceCoursesPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const courses = await listCourses();

  return (
    <section className="page-stack">
      <AdminPageHeader path="/admin/club-courses" />
      <StaffPageHeader
        description="Volunteer training courses the conference writes. A published course appears for every club that has turned Volunteer courses on; who takes it and who passes stays with that club."
        primary={<Link className="primary-button" href="/admin/club-courses/new"><Plus aria-hidden="true" size={14} /> New course</Link>}
      />
      <section className="panel">
        <ConferenceCourses courses={courses} />
      </section>
    </section>
  );
}

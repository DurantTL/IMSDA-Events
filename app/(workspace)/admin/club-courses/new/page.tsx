import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { CourseEditor } from "@/components/course-editor";
import { StaffPageHeader } from "@/components/staff-page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";

export const metadata: Metadata = { title: "New training course" };
export const dynamic = "force-dynamic";

/** Write a training course draft (#493). */
export default async function NewCoursePage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");

  return (
    <section className="page-stack">
      <AdminPageHeader path="/admin/club-courses/new" />
      <StaffPageHeader description="A new course is a draft: clubs see it only after you publish it. Write it in your own words." />
      <section className="panel">
        <CourseEditor course={null} />
      </section>
    </section>
  );
}

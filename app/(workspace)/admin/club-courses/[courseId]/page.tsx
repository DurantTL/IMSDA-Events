import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { CourseEditor } from "@/components/course-editor";
import { StaffPageHeader } from "@/components/staff-page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { loadCourseForEdit } from "@/modules/training-courses/conference";

export const metadata: Metadata = { title: "Edit training course" };
export const dynamic = "force-dynamic";

/** Change a training course (#493). */
export default async function EditCoursePage({ params }: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await params;
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const course = await loadCourseForEdit(courseId);
  if (!course) notFound();

  return (
    <section className="page-stack">
      <AdminPageHeader path={`/admin/club-courses/${courseId}`} />
      <StaffPageHeader description="A saved change shows at once if the course is published. Passes already recorded stay." />
      <section className="panel">
        <CourseEditor course={course} />
      </section>
    </section>
  );
}

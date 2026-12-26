import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { PublicCourse } from "@/components/public-course";
import { checkClubCourseLinkRateLimit } from "@/modules/rate-limit/service";
import { readPublicCourse } from "@/modules/training-courses/public";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed or leaked through a referrer.
export const metadata: Metadata = {
  title: "Take a course",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/**
 * The page a course link opens (#493), with no sign-in. It shows the course and lesson titles, never a person's name. An
 * unknown or turned-off link, a course no longer published and a club with courses off are "not found".
 */
export default async function PublicCoursePage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const requestLike = new Request("http://course.invalid/", { headers: await headers() });
  const rateLimit = await checkClubCourseLinkRateLimit(requestLike, token);
  if (!rateLimit.allowed) {
    return (
      <main className="public-registration-page public-manage-page">
        <section className="public-registration-not-found">
          <p className="public-registration-eyebrow">Please wait</p>
          <h1>Too many attempts</h1>
          <p>Try this link again in a few minutes.</p>
        </section>
      </main>
    );
  }
  const view = await readPublicCourse(token);
  if (!view) notFound();

  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <span className="public-registration-secure">
            <LockKeyhole size={15} aria-hidden="true" />
            Private course link
          </span>
        </div>
      </header>
      <section className="public-registration-hero public-manage-hero">
        <div>
          <h1>{view.title}</h1>
          <p>Read the lessons, then take the quiz.</p>
        </div>
      </section>
      <div className="public-manage-layout">
        <section aria-label="Course" className="public-manage-card">
          <PublicCourse token={token} view={view} />
        </section>
      </div>
    </main>
  );
}

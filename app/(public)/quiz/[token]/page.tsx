import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { PublicClubQuiz } from "@/components/public-club-quiz";
import { quizPlural, timeLimitLabel } from "@/modules/club-quizzes/domain";
import { readPublicQuiz } from "@/modules/club-quizzes/share";
import { checkClubQuizLinkRateLimit } from "@/modules/rate-limit/service";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed or leaked through a referrer.
export const metadata: Metadata = {
  title: "Take a quiz",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/**
 * The page a quiz link opens (#1702), with no sign-in. It shows the quiz's title (and the unit's name for a unit link),
 * never a person's name, and no question until the attempt starts. An unknown or turned-off link, and a club with quizzes
 * off, are "not found".
 */
export default async function PublicClubQuizPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const requestLike = new Request("http://quiz.invalid/", { headers: await headers() });
  const rateLimit = await checkClubQuizLinkRateLimit(requestLike, token);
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
  const view = await readPublicQuiz(token);
  if (!view) notFound();

  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <span className="public-registration-secure">
            <LockKeyhole size={15} aria-hidden="true" />
            Private quiz link
          </span>
        </div>
      </header>
      <section className="public-registration-hero public-manage-hero">
        <div>
          {view.teamName !== null && <p className="public-registration-eyebrow" translate="no">{view.teamName}</p>}
          <h1>{view.title}</h1>
          <p>{`${quizPlural(view.questionCount, "question")}. ${timeLimitLabel(view.timeLimitMinutes)}.`}</p>
        </div>
      </section>
      <div className="public-manage-layout">
        <section aria-label="Quiz" className="public-manage-card">
          <PublicClubQuiz
            initialState={view.state}
            score={view.state === "finished" ? { correct: view.correct, total: view.total } : null}
            token={token}
          />
        </section>
      </div>
    </main>
  );
}

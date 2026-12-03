import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { ClubFormFillIn } from "@/components/club-form-fill-in";
import { ClubFormError } from "@/modules/club-forms/errors";
import { resolveMadeFormLinkForFill } from "@/modules/club-made-forms/public";
import { checkClubFormLinkRateLimit } from "@/modules/rate-limit/service";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed or leaked through a referrer.
export const metadata: Metadata = {
  title: "Fill in a form",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/**
 * The page a club-made form's private link opens (#2098): the club's name, the form, the club's note, the child's
 * name from the roster and the questions. Opening it does not use the link up; only sending answers does.
 */
export default async function PublicClubMadeFormPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const requestLike = new Request("http://club-made-forms.invalid/", { headers: await headers() });
  const rateLimit = await checkClubFormLinkRateLimit(requestLike, token, "read");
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
  const view = await resolveMadeFormLinkForFill(token).catch((error: unknown) => {
    if (error instanceof ClubFormError && error.code === "LINK_UNAVAILABLE") return null;
    throw error;
  });
  if (!view) notFound();

  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <span className="public-registration-secure">
            <LockKeyhole size={15} aria-hidden="true" />
            Private form link
          </span>
        </div>
      </header>
      <section className="public-registration-hero public-manage-hero">
        <div>
          <p className="public-registration-eyebrow" translate="no">{view.clubName}</p>
          <h1 translate="no">{view.formName}</h1>
          {view.childName && <p>For <strong translate="no">{view.childName}</strong></p>}
          {view.note && <p translate="no" data-testid="made-form-note">{view.note}</p>}
          <p>This link works once. After you send your answers, it stops working.</p>
        </div>
      </section>
      <div className="public-manage-layout club-form-public">
        <ClubFormFillIn
          definition={view.definition}
          madeForm
          mode="link"
          sectionNotes={{}}
          sensitiveFieldKeys={[]}
          todayDate={view.today}
          token={token}
        />
      </div>
    </main>
  );
}

import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { ParentSignupForm } from "@/components/parent-signup-form";
import { ParentSignupError } from "@/modules/parent-signups/errors";
import { resolveParentInvitation } from "@/modules/parent-signups/public";
import { checkParentSignupRateLimit } from "@/modules/rate-limit/service";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed or leaked through a referrer.
export const metadata: Metadata = {
  title: "Finish your child's sign-up",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default async function ParentInvitationPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const requestLike = new Request("http://parent-signup.invalid/", { headers: await headers() });
  const rateLimit = await checkParentSignupRateLimit(requestLike, token, "read");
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
  const view = await resolveParentInvitation(token).catch((error: unknown) => {
    if (error instanceof ParentSignupError && error.code === "UNAVAILABLE") return null;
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
            Private link
          </span>
        </div>
      </header>
      <section className="public-registration-hero public-manage-hero">
        <div>
          <p className="public-registration-eyebrow">{view.eventName}</p>
          <h1>Finish <span translate="no">{view.childFirstName}</span>&apos;s sign-up</h1>
          <p>The club&apos;s director reviews your answers. Nothing is final until they are approved.</p>
        </div>
      </section>
      <div className="public-manage-layout club-form-public">
        <ParentSignupForm
          classes={view.classes}
          definition={view.definition}
          mode="invite"
          needsBirthDate={view.needsBirthDate}
          securityCheck={await securityCheckConfigForPage()}
          token={token}
        />
      </div>
    </main>
  );
}

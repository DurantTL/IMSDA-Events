import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { ParentSignupForm } from "@/components/parent-signup-form";
import { ParentSignupError } from "@/modules/parent-signups/errors";
import { resolveParentSignup } from "@/modules/parent-signups/public";
import { checkParentSignupRateLimit } from "@/modules/rate-limit/service";
import { securityCheckConfigForPage } from "@/modules/security/security-check-config";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed or leaked through a referrer.
export const metadata: Metadata = {
  title: "Parent sign-up",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default async function ParentSignupPage({ params }: { params: Promise<{ token: string }> }) {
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
  const view = await resolveParentSignup(token).catch((error: unknown) => {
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
          <p className="public-registration-eyebrow" translate="no">{view.clubName}</p>
          <h1>Sign up your child for {view.eventName}</h1>
          <p>The club&apos;s director reviews every sign-up. Nothing is final until it is approved.</p>
        </div>
      </section>
      <div className="public-manage-layout club-form-public">
        {view.closed ? (
          <p className="public-manage-empty">Registration for this event has closed.</p>
        ) : (
          <ParentSignupForm classes={view.classes} definition={view.definition} mode="new" securityCheck={await securityCheckConfigForPage()} token={token} />
        )}
      </div>
    </main>
  );
}

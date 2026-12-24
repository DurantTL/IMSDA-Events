import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { ClubAutopayStop } from "@/components/club-autopay-stop";
import { loadAutopayStopView } from "@/modules/club-payments/autopay-repository";
import { checkClubChargePayRateLimit } from "@/modules/rate-limit/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Stop automatic charges",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/**
 * The page the emailed stop link opens (#2366). No sign-in. Opening it changes nothing; the button stops the charges. It
 * shows the club, what the plan is for, the card label and the dates still to be charged, and nothing about the payer.
 */
export default async function StopAutomaticChargesPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const requestLike = new Request("http://club-autopay.invalid/", { headers: await headers() });
  const rateLimit = await checkClubChargePayRateLimit(requestLike, token, "read");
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
  const view = await loadAutopayStopView(token);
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
          <h1>Automatic charges</h1>
          <p>Stop the club from charging your saved card for later payments.</p>
        </div>
      </section>
      <div className="public-manage-layout">
        <ClubAutopayStop token={token} view={view} />
      </div>
    </main>
  );
}

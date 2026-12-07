import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { ClubChargePayment } from "@/components/club-charge-payment";
import { loadPublicClubCharge } from "@/modules/club-payments/charge-checkout";
import { checkClubChargePayRateLimit } from "@/modules/rate-limit/service";
import { getRequestNonce } from "@/modules/security/request-nonce";

export const dynamic = "force-dynamic";

// The token is in the path, so nothing about this page may be cached, indexed, or leaked through a referrer
// (next.config.ts sets the matching headers).
export const metadata: Metadata = {
  title: "Pay a club by card",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/**
 * The page a club charge's private pay link opens (#2094). No sign-in. It shows the club's name, what the payment is for and
 * the amounts the server works out, and nothing else about the club. An unknown, replaced or malformed link is "not found".
 * Rate limited like the link's API.
 */
export default async function ClubChargePayPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ stripe?: string }> }) {
  await connection();
  const { token } = await params;
  const { stripe } = await searchParams;
  const requestLike = new Request("http://club-charges.invalid/", { headers: await headers() });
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
  const view = await loadPublicClubCharge(token);
  if (!view) notFound();
  const nonce = await getRequestNonce();
  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <span className="public-registration-secure">
            <LockKeyhole size={15} aria-hidden="true" />
            Private payment link
          </span>
        </div>
      </header>
      <section className="public-registration-hero public-manage-hero">
        <div>
          <p className="public-registration-eyebrow" translate="no">{view.clubName}</p>
          <h1>{view.state.available && view.state.provider === "PAYPAL" ? "Pay with PayPal" : "Pay by card"}</h1>
          <p>Your card payment goes straight to the club&apos;s own account. You will see the total before you pay.</p>
        </div>
      </section>
      <div className="public-manage-layout">
        <ClubChargePayment nonce={nonce} returnedFrom={stripe === "canceled" || stripe === "paid" ? stripe : null} token={token} view={view} />
      </div>
    </main>
  );
}

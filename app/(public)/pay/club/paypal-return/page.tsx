import type { Metadata } from "next";
import { connection } from "next/server";
import { LockKeyhole } from "lucide-react";
import { BrandLink } from "@/components/brand-link";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your PayPal payment",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

const results: Record<string, { heading: string; body: string }> = {
  paid: { heading: "Payment received", body: "Thank you. Your payment went through, and a receipt is on its way to the email address you gave." },
  confirming: { heading: "We are confirming your payment", body: "PayPal has your payment and we are waiting for the confirmation. This usually takes a few seconds. You don't need to pay again. When it arrives, a receipt will be emailed to you. If you get no receipt within a day, ask the club's director." },
  canceled: { heading: "Payment not finished", body: "You left PayPal before paying, so nothing was charged. Open the payment link you were sent and choose Continue to PayPal to try again." },
  failed: { heading: "The payment could not be completed", body: "PayPal did not take the payment, so nothing was charged. Open the payment link you were sent to try again." },
  unavailable: { heading: "Card payment isn't available", body: "Card payment isn't available for this club right now. Nothing was charged. Please ask the club's director how to pay." },
  unknown: { heading: "We could not find that payment", body: "This page was opened without a payment to show. If you meant to pay, open the payment link you were sent. If you think you were charged, ask the club's director." },
};

/**
 * Where a payer lands after PayPal's approval page (#2102). It names no club, amount or person: the payer's private pay link
 * never goes through PayPal, so this page only says how the payment ended, in words. No sign-in.
 */
export default async function PayPalReturnPage({ searchParams }: { searchParams: Promise<{ outcome?: string }> }) {
  await connection();
  const { outcome } = await searchParams;
  const result = (outcome && Object.hasOwn(results, outcome) ? results[outcome] : results.unknown)!;
  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
          <span className="public-registration-secure">
            <LockKeyhole size={15} aria-hidden="true" />
            Private payment
          </span>
        </div>
      </header>
      <section className="public-registration-not-found" role="status">
        <p className="public-registration-eyebrow">PayPal</p>
        <h1>{result.heading}</h1>
        <p>{result.body}</p>
      </section>
    </main>
  );
}

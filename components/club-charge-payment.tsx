"use client";

import { formatLongDate } from "@/modules/calendar/domain";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { EmailInput } from "@/components/email-input";
import { FormMessage } from "@/components/form-message";
import { attachSquare, destroySquare, squareCall, squareRetryUrl, SquareScript } from "@/components/square-script";
import { SubmitButton } from "@/components/submit-button";
import { formatCents } from "@/modules/payments/format-cents";
import { Money } from "@/components/exact-value";
import { clubChargeRefundLabels } from "@/modules/club-payments/charge-domain";
import { conferenceDateFormat } from "@/modules/calendar/conference-format";
import type { PublicChargeView } from "@/modules/club-payments/charge-checkout";
import styles from "./club-charge-payment.module.css";

/**
 * A club charge's private pay page (#2094). It shows the club, what the payment is for and the server's own amounts, then
 * Square's card fields for the CLUB's account, or, when the club's church uses Stripe (#2096) or PayPal (#2102), a button that sends
 * the payer to that company's own secure page: a card number never touches this site. The browser sends only Square's one-time token (Square
 * only), a request key and the receipt address: never an amount. After sending, it waits for the signed confirmation and says
 * so plainly; it never calls a payment done on its own.
 */

type SquareCard = {
  attach(selector: string): Promise<void>;
  tokenize(): Promise<{ status: string; token?: string; errors?: Array<{ message?: string }> }>;
  destroy?(): Promise<void>;
};

type SquareSdk = { payments(applicationId: string, locationId: string): Promise<{ card(): Promise<SquareCard> }> | { card(): Promise<SquareCard> } };

/** Another component declares `window.Square` with a card-and-wallet shape; this page uses the card only. */
function squareSdk(): SquareSdk | undefined {
  return (window as unknown as { Square?: SquareSdk }).Square;
}

type Phase = "FORM" | "SENDING" | "CONFIRMING" | "PAID" | "STILL_CONFIRMING";

const POLL_MS = 3000;
const POLL_LIMIT = 20;

async function readStatus(endpoint: string) {
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) return null;
  const body = await response.json().catch(() => null) as { status?: { status: string; confirming: boolean; failed: boolean } } | null;
  return body?.status ?? null;
}

/** The hosted pages a payer is ever sent to from here: Stripe's checkout, or PayPal's own website (sandbox or live). */
const HOSTED_PREFIXES: Record<"STRIPE" | "PAYPAL", string[]> = {
  STRIPE: ["https://checkout.stripe.com/"],
  PAYPAL: ["https://www.paypal.com/", "https://www.sandbox.paypal.com/"],
};

/** The consent sentence, word for word, with the club's name, dates and amounts kept from browser translation. */
function ConsentWording({ clubName, text }: { clubName: string; text: string }) {
  const listStart = "these dates: ";
  const from = text.indexOf(listStart) + listStart.length;
  const to = text.indexOf(". I can stop", from);
  const name = text.indexOf(clubName);
  if (name < 0 || from < listStart.length || to < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, name)}<span translate="no">{clubName}</span>{text.slice(name + clubName.length, from)}<span translate="no">{text.slice(from, to)}</span>{text.slice(to)}
    </>
  );
}

export function ClubChargePayment({ token, view, nonce, returnedFrom }: { token: string; view: PublicChargeView; nonce?: string; returnedFrom?: string | null }) {
  const endpoint = `/api/public/club-charges/${encodeURIComponent(token)}`;
  const cardId = useId().replace(/:/g, "");
  const cardRef = useRef<SquareCard | null>(null);
  // The request key and the one-time card token travel together: an uncertain retry sends both unchanged, so it is the same
  // request to Square. Both are cleared only after a definite answer.
  const pendingPayment = useRef<{ requestKey: string; sourceId: string; autopay: boolean } | null>(null);
  // Automatic charges (#2366): unticked until the payer ticks it. A retry of the same request keeps the first choice.
  const [autopay, setAutopay] = useState(false);
  const offer = view.autopay ?? null;
  const [paidHere, setPaidHere] = useState(false);
  const [sdkReady, setSdkReady] = useState(false);
  const [sdkFailed, setSdkFailed] = useState(false);
  const [cardReady, setCardReady] = useState(false);
  const [cardFailed, setCardFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [retryUrl, setRetryUrl] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const [error, setError] = useState("");
  const state = view.state;
  const square = state.available && state.provider === "SQUARE" ? state.square : null;
  const stripe = state.available && state.provider === "STRIPE";
  const paypal = state.available && state.provider === "PAYPAL";
  // Stripe and PayPal take the card (or wallet) on their own page: there is no card form here, and the club's own company is named.
  const hosted = stripe || paypal;
  const hostedName = paypal ? "PayPal" : "Stripe";
  // A payer who comes back from Stripe without paying can open the same checkout again; one who paid waits for the confirmation.
  const cameBackUnpaid = stripe && returnedFrom === "canceled";
  // A Stripe checkout that is still open (the link was opened again, or the payer left Stripe's page) is picked back up with a
  // button, never reported as "sent". Only a payer who has just come back from Stripe's "paid" address waits for the confirmation.
  // A PayPal order that is still open is picked back up the same way: "Continue to PayPal", never "payment sent".
  const continueAtHosted = (stripe && view.stripeCheckoutOpen && returnedFrom !== "paid") || (paypal && view.paypalCheckoutOpen);
  const [phase, setPhase] = useState<Phase>(view.status === "PAID" ? "PAID" : view.confirming && !cameBackUnpaid && !continueAtHosted ? "CONFIRMING" : "FORM");

  // A page restored from the back-forward cache (the payer pressed Back from Stripe or PayPal) must not stay on "Opening…".
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setPhase((current) => (current === "SENDING" ? "FORM" : current));
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  // The card stays attached while the payment is sent, and is torn down only once it is confirming or paid.
  const showingCard = phase === "FORM" || phase === "SENDING";
  useEffect(() => {
    if (!square || !sdkReady || !showingCard || cardRef.current || !squareSdk()) return;
    let active = true;
    void (async () => {
      try {
        const payments = await squareCall(squareSdk()!.payments(square.applicationId, square.locationId));
        if (!active) return;
        const card = await attachSquare(await squareCall(payments.card(), destroySquare), `#${cardId}`);
        if (!active) {
          destroySquare(card);
          return;
        }
        cardRef.current = card;
        setCardReady(true);
      } catch {
        if (active) setCardFailed(true);
      }
    })();
    return () => {
      active = false;
      destroySquare(cardRef.current);
      cardRef.current = null;
      setCardReady(false);
      setCardFailed(false);
    };
  }, [square, sdkReady, showingCard, cardId, loadAttempt]);

  useEffect(() => {
    if (phase !== "CONFIRMING") return;
    let tries = 0;
    let timer: number | undefined;
    const tick = async () => {
      tries += 1;
      const status = await readStatus(endpoint).catch(() => null);
      if (status?.status === "PAID") {
        setPaidHere(true);
        setPhase("PAID");
        return;
      }
      if (status && !status.confirming && status.failed) {
        setError("Your card was not charged. Please try again.");
        pendingPayment.current = null;
        setPhase("FORM");
        return;
      }
      if (tries >= POLL_LIMIT) {
        setPhase("STILL_CONFIRMING");
        return;
      }
      timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    timer = window.setTimeout(() => void tick(), POLL_MS);
    return () => window.clearTimeout(timer);
  }, [phase, endpoint]);

  function retryCardForm() {
    // The button goes away with the failure box: keep keyboard focus at the card form.
    document.getElementById(cardId)?.focus();
    const nextUrl = square ? squareRetryUrl(square.scriptUrl) : null;
    if (nextUrl) setRetryUrl(nextUrl);
    setSdkFailed(false);
    setCardFailed(false);
    // A script that already loaded only needs its card form built again; one that failed is requested again.
    setSdkReady(Boolean(squareSdk()));
    setLoadAttempt((attempt) => attempt + 1);
  }

  async function pay(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setEmailError("Enter an email address for your receipt.");
      return;
    }
    setEmailError("");
    if (!hosted && !cardRef.current) {
      setError("The card form is still loading. Try again in a moment.");
      return;
    }
    setPhase("SENDING");
    try {
      if (!pendingPayment.current) {
        if (hosted) {
          // Stripe and PayPal take the payment on their own page, so there is no card token to send.
          pendingPayment.current = { requestKey: crypto.randomUUID(), sourceId: "", autopay };
        } else {
          const tokenized = await cardRef.current!.tokenize();
          if (tokenized.status !== "OK" || !tokenized.token) {
            throw new Error(tokenized.errors?.find((entry) => entry.message)?.message ?? "Review the card details and try again.");
          }
          pendingPayment.current = { requestKey: crypto.randomUUID(), sourceId: tokenized.token, autopay };
        }
      }
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...(pendingPayment.current.sourceId ? { sourceId: pendingPayment.current.sourceId } : {}), requestKey: pendingPayment.current.requestKey, payerEmail: email.trim(), ...(offer && pendingPayment.current.autopay ? { autopay: { version: offer.version, text: offer.text } } : {}) }),
        });
      } catch {
        // No answer: Square may have the payment, so the same key and token are kept for the retry.
        throw new Error("We couldn't confirm your payment yet. Please try again in a moment: you won't be charged twice.");
      }
      const body = await response.json().catch(() => ({})) as { message?: string; outcome?: string; redirectUrl?: string };
      if (!response.ok) {
        // Only an uncertain answer keeps the key and token; a definite one starts over with a new card token and key.
        if (response.status !== 503 && response.status !== 429 && response.status < 500) pendingPayment.current = null;
        throw new Error(body.message ?? "The payment could not be completed.");
      }
      pendingPayment.current = null;
      if (body.redirectUrl) {
        if (!hosted || !HOSTED_PREFIXES[paypal ? "PAYPAL" : "STRIPE"].some((prefix) => body.redirectUrl!.startsWith(prefix))) throw new Error("The payment page could not be opened. Please try again.");
        // The payer finishes on the company's page; the phase stays "sending" until the browser leaves.
        window.location.assign(body.redirectUrl);
        return;
      }
      if (body.outcome === "PAID") {
        setPaidHere(true);
        setPhase("PAID");
      } else {
        setPhase("CONFIRMING");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The payment could not be completed.");
      setPhase("FORM");
    }
  }

  const summary = (
    <>
      <p className={styles.club}>{view.clubName}</p>
      <p className={styles.what}>{view.description}</p>
      {view.plan && (
        <dl className={styles.amounts}>
          <div className={styles.amountRow}><dt>Payment</dt><dd>{`${view.plan.sequence} of ${view.plan.partCount}${view.plan.dueDate ? `, due ${formatLongDate(view.plan.dueDate)}` : ""}`}</dd></div>
          <div className={styles.amountRow}><dt>Paid so far</dt><dd><Money cents={view.plan.paidCents} /></dd></div>
          <div className={styles.amountRow}><dt>Left to pay</dt><dd><Money cents={view.plan.leftCents} /></dd></div>
        </dl>
      )}
      <dl className={styles.amounts}>
        <div className={styles.amountRow}><dt>Amount</dt><dd><Money cents={view.quote.amountCents} /></dd></div>
        {view.quote.surchargeCents > 0 && <div className={styles.amountRow}><dt>Card fee</dt><dd><Money cents={view.quote.surchargeCents} /></dd></div>}
        <div className={`${styles.amountRow} ${styles.total}`}><dt>Total</dt><dd><Money cents={view.quote.totalCents} /></dd></div>
      </dl>
    </>
  );

  if (phase === "PAID") {
    return (
      <section aria-label="Payment" className={styles.card}>
        {summary}
        <p className="inline-notice success" role="status">{paidHere ? "Payment received. Thank you. A receipt is on its way to your email." : "This has been paid. Thank you."}</p>
        {view.refund.state !== "NONE" && (
          <p className="inline-notice" role="status">
            {clubChargeRefundLabels[view.refund.state]}: <Money cents={view.refund.refundedCents} />{view.refund.refundedAt ? ` on ${conferenceDateFormat({ dateStyle: "medium" }).format(new Date(view.refund.refundedAt))}` : ""}.
          </p>
        )}
      </section>
    );
  }

  if (!state.available) {
    return (
      <section aria-label="Payment" className={styles.card}>
        {summary}
        <p className={`inline-notice ${view.status === "PAID" ? "success" : "error"} ${styles.notice}`} role="status">{state.message}</p>
      </section>
    );
  }

  if (phase === "CONFIRMING" || phase === "STILL_CONFIRMING") {
    return (
      <section aria-label="Payment" className={styles.card}>
        {summary}
        <p className={`inline-notice ${styles.notice}`} role="status">
          {phase === "CONFIRMING"
            ? "Your payment was sent. We are waiting for the confirmation. This usually takes a few seconds. Please don't pay again."
            : "We are still waiting for the confirmation. You don't need to pay again. When it arrives, a receipt will be emailed to you. If you get no receipt within a day, ask the club's director."}
        </p>
      </section>
    );
  }

  return (
    <section aria-label="Payment" className={styles.card}>
      {summary}
      {view.autopayDate && <p className={`inline-notice ${styles.notice}`} role="status">{`This payment is set to be charged automatically on ${formatLongDate(view.autopayDate)}. You do not need to pay it now.`}</p>}
      {square && (
        <SquareScript
          key={loadAttempt}
          id={`square-web-payments-club-${square.environment}-${loadAttempt}`}
          nonce={nonce}
          onError={() => setSdkFailed(true)}
          onReady={() => { setSdkReady(true); setSdkFailed(false); }}
          src={retryUrl ?? square.scriptUrl}
        />
      )}
      <form noValidate onSubmit={(event) => void pay(event)}>
        <div className={styles.field}>
          <label htmlFor="club-charge-email">Email for your receipt</label>
          <EmailInput
            aria-describedby="club-charge-email-help"
            autoComplete="email"
            id="club-charge-email"
            label="Email"
            onValueChange={setEmail}
            value={email}
          />
          <p className={styles.help} id="club-charge-email-help">{emailError || (offer && autopay ? "Your receipt, and emails about automatic charges with the link to stop them, are sent here." : "Your receipt is sent here. It is not used for anything else.")}</p>
        </div>
        {hosted ? (
          <p className={styles.help}>{continueAtHosted ? `Your payment is not finished yet. Continue on ${hostedName}'s secure page to pay. ` : `You will finish paying on ${hostedName}'s secure page. `}{`Your payment details go to ${hostedName}, not to this site.`}</p>
        ) : (
          <div className={styles.field}>
            <span id={`${cardId}-label`}>Card</span>
            {!cardReady && !cardFailed && !sdkFailed && <p className={styles.help} role="status">Loading secure card form…</p>}
            <div aria-labelledby={`${cardId}-label`} className={styles.cardFields} id={cardId} role="group" tabIndex={-1} />
          </div>
        )}
        {offer && view.autopayResume && <p className={styles.help}>Automatic charges were chosen for this payment. To keep them, tick the box and use the same email address. If you do not, that payment page is closed and a new one is opened.</p>}
        {offer && (
          <label className={styles.check}>
            <input checked={autopay} disabled={phase === "SENDING"} onChange={(event) => { setAutopay(event.target.checked); pendingPayment.current = null; }} type="checkbox" />
            <span><ConsentWording clubName={view.clubName} text={offer.text} /></span>
          </label>
        )}
        {!hosted && (sdkFailed || cardFailed) && (
          <div className={`inline-notice error ${styles.failure}`} role="alert">
            <p>The card form could not load. Try again, or ask the club&apos;s director how else to pay.</p>
            <button className="secondary-button" disabled={phase === "SENDING"} onClick={retryCardForm} type="button">Try again</button>
          </div>
        )}
        <div className={styles.actions}>
          <SubmitButton disabled={!hosted && !cardReady} label={continueAtHosted ? `Continue to ${hostedName}` : `Pay ${formatCents(view.quote.totalCents)}`} submitting={phase === "SENDING"} submittingLabel={hosted ? `Opening ${hostedName}…` : "Paying…"} />
        </div>
        <FormMessage message={error} tone="error" />
      </form>
    </section>
  );
}

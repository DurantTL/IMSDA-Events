"use client";

import { LoaderCircle, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Money } from "@/components/exact-value";
import { attachSquare, destroySquare, squareCall, squareRetryUrl, SquareScript } from "@/components/square-script";
import { merchandiseLines, PublicMerchandiseStep, type MerchandiseSelection } from "@/components/public-merchandise-step";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import type { MerchandiseCardView } from "@/modules/merchandise/card-payments";
import { formatCents } from "@/modules/payments/format-cents";
import styles from "./merchandise-card-purchase.module.css";

type Card = {
  attach(selector: string): Promise<void>;
  destroy?(): Promise<void>;
  tokenize(details: {
    amount: string;
    billingContact?: { givenName?: string; familyName?: string; email?: string; phone?: string };
    currencyCode: "USD";
    intent: "CHARGE";
    customerInitiated: true;
    sellerKeyedIn: false;
  }): Promise<{ status: string; token?: string; errors?: Array<{ message?: string }> }>;
};

type Target = { orderId: string | null; totalCents: number; feeCents: number };
type Line = { variantId: string; quantity: number };

/** A payment whose result is not known: exactly what was sent, kept so "Try again" repeats it and nothing else. */
type Unconfirmed = { target: Target; lines: Line[]; message: string };

export const merchandiseQuoteDelayMs = 600;
export const merchandiseUnconfirmedMessage = "The payment result was not confirmed. Press Try again: you will not be charged twice.";

/**
 * Buying merchandise after registering, and paying an unpaid merchandise order, by Square card (#147). Renders nothing
 * unless the event has online merchandise turned on. Every amount shown comes from the server's quote; a payment whose
 * total no longer matches it is refused there. Kept apart from the registration payment form and its balance.
 */
export function MerchandiseCardPurchase({ endpoint, nonce, headingLevel = 3 }: {
  endpoint: string;
  nonce?: string;
  headingLevel?: 3 | 5;
}) {
  const instanceId = useId().replace(/[^A-Za-z0-9_-]/g, "");
  const containerId = `merchandise-card-${instanceId}`;
  const cardRef = useRef<Card | null>(null);
  // One key and card token per intended payment: a retry after a lost answer cannot charge twice.
  const attemptRef = useRef<{ key: string; sourceId: string | null }>({ key: "", sourceId: null });
  const [view, setView] = useState<MerchandiseCardView | null>(null);
  const [selection, setSelection] = useState<MerchandiseSelection>({});
  const [orderId, setOrderId] = useState<string | null>(null);
  const [quote, setQuote] = useState<{ totalCents: number; feeCents: number; forCart: string } | null>(null);
  const [quoteError, setQuoteError] = useState("");
  const [sdkReady, setSdkReady] = useState(false);
  const [cardReady, setCardReady] = useState(false);
  const [cardFailed, setCardFailed] = useState(false);
  const [scriptFailed, setScriptFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [retryUrl, setRetryUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<Unconfirmed | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "pending"; message: string } | null>(null);

  /** A refresh after paying. A failed one keeps what is already shown. */
  const load = useCallback(async () => {
    try {
      const response = await fetch(endpoint, { cache: "no-store" });
      if (response.ok) setView(await response.json() as MerchandiseCardView);
    } catch {
      // The view and its notice stay as they are.
    }
  }, [endpoint]);

  useEffect(() => {
    let active = true;
    void fetch(endpoint, { cache: "no-store" })
      .then(async (response) => (response.ok ? await response.json() as MerchandiseCardView : { available: false as const }))
      .catch(() => ({ available: false as const }))
      .then((next) => { if (active) setView(next); });
    return () => { active = false; };
  }, [endpoint]);

  const offer = view?.available ? view.offer : null;
  const cart = merchandiseLines(offer, selection).map((line) => ({ variantId: line.variantId, quantity: line.quantity }));
  const cartKey = JSON.stringify(cart);

  useEffect(() => {
    const lines = JSON.parse(cartKey) as typeof cart;
    if (lines.length === 0) return;
    let active = true;
    // Waits for the choosing to stop, so changing a quantity several times asks for one price.
    const timer = window.setTimeout(() => void submitJson(endpoint, { action: "quote", lines }, { idempotent: true }).then((response) => {
      if (!active) return;
      const body = response.unavailable ? null : response.body as { quote?: { totalCents: number; feeCents: number }; message?: string };
      if (response.unavailable || !response.ok || !body?.quote) {
        setQuote(null);
        setQuoteError(response.unavailable ? unavailableMessage(response) : body?.message ?? "The price could not be checked.");
        return;
      }
      setQuoteError("");
      setQuote({ ...body.quote, forCart: cartKey });
    }), merchandiseQuoteDelayMs);
    return () => { active = false; window.clearTimeout(timer); };
  }, [cartKey, endpoint]);

  const order = view?.available ? view.orders.find((candidate) => candidate.id === orderId) : undefined;
  const target: Target | null = unconfirmed
    ? unconfirmed.target
    : order?.payable
      ? { orderId: order.id, totalCents: order.payable.totalCents, feeCents: order.payable.feeCents }
      : cart.length > 0 && quote?.forCart === cartKey
        ? { orderId: null, totalCents: quote.totalCents, feeCents: quote.feeCents }
        : null;
  const square = view?.available ? view.square : null;
  // A retry reuses the card token already made, so it needs no card form.
  const cardNeeded = Boolean(target) && !unconfirmed;

  useEffect(() => {
    if (!cardNeeded || !sdkReady || !square || !window.Square || cardRef.current) return;
    let active = true;
    void (async () => {
      try {
        const payments = await squareCall(window.Square!.payments(square.applicationId, square.locationId));
        if (!active) return;
        const card = await attachSquare(await squareCall(payments.card() as unknown as Promise<Card>, destroySquare), `#${containerId}`);
        if (!active) { destroySquare(card); return; }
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
  }, [cardNeeded, containerId, sdkReady, square, loadAttempt]);

  function retryCardForm() {
    // The button goes away with the failure message: keep keyboard focus at the card form.
    document.getElementById(containerId)?.focus();
    const nextUrl = square ? squareRetryUrl(square.scriptUrl) : null;
    if (nextUrl) setRetryUrl(nextUrl);
    setScriptFailed(false);
    setCardFailed(false);
    // A script that already loaded only needs its card form built again; one that failed is requested again.
    setSdkReady(Boolean(window.Square));
    setLoadAttempt((attempt) => attempt + 1);
  }

  function resetAttempt() {
    attemptRef.current = { key: "", sourceId: null };
  }

  function chooseCart(next: MerchandiseSelection) {
    resetAttempt();
    setOrderId(null);
    setNotice(null);
    setQuoteError("");
    setSelection(next);
  }

  function chooseOrder(id: string) {
    resetAttempt();
    setSelection({});
    setNotice(null);
    setQuoteError("");
    setOrderId(id);
  }

  async function pay() {
    if (!view?.available || !target || busy || (!unconfirmed && !cardRef.current)) return;
    const lines = unconfirmed?.lines ?? cart;
    const sent = target;
    setBusy(true);
    setNotice(null);
    const keep = (message = merchandiseUnconfirmedMessage) => setUnconfirmed({ target: sent, lines, message });
    try {
      if (!attemptRef.current.sourceId) {
        const tokenized = await cardRef.current!.tokenize({
          amount: (sent.totalCents / 100).toFixed(2),
          billingContact: view.billingContact,
          currencyCode: "USD",
          intent: "CHARGE",
          customerInitiated: true,
          sellerKeyedIn: false,
        });
        if (tokenized.status !== "OK" || !tokenized.token) {
          setNotice({ tone: "error", message: tokenized.errors?.[0]?.message ?? "Check the card details and try again." });
          return;
        }
        attemptRef.current = { key: crypto.randomUUID(), sourceId: tokenized.token };
      }
      const response = await submitJson(endpoint, {
        action: "pay",
        idempotencyKey: attemptRef.current.key,
        sourceId: attemptRef.current.sourceId,
        expectedTotalCents: sent.totalCents,
        ...(sent.orderId ? { orderId: sent.orderId } : { lines }),
      }, { idempotent: true });
      // No answer, or a timeout that may still be running at Square.
      if (response.unavailable || response.status === 0) {
        keep();
        return;
      }
      const body = response.body as { payment?: { status: string; message: string }; message?: string; error?: string };
      if (!response.ok || !body.payment) {
        if (response.status === 429) {
          keep("Too many payment attempts. Wait a few minutes, then press Try again: you will not be charged twice.");
          return;
        }
        if (body.error === "PAYMENT_RESULT_UNCERTAIN" || body.error === "PAYMENT_OPERATION_CONFLICT" || response.status >= 500) {
          keep();
          return;
        }
        resetAttempt();
        setUnconfirmed(null);
        setNotice({ tone: "error", message: body.message ?? "The payment could not be completed. Try again." });
        if (response.status === 409) { setQuote(null); setSelection({}); }
        // The first charge may have gone through: nothing is left selected to pay again at once.
        if (body.error === "PAYMENT_NOT_CONFIRMED") setOrderId(null);
        await load();
        return;
      }
      resetAttempt();
      setUnconfirmed(null);
      setNotice({ tone: body.payment.status === "SUCCEEDED" ? "success" : body.payment.status === "FAILED" ? "error" : "pending", message: body.payment.message });
      setSelection({});
      setOrderId(null);
      await load();
    } catch {
      if (attemptRef.current.sourceId) keep();
      else setNotice({ tone: "error", message: "The card could not be checked. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const noticeBox = notice && <div className={`public-square-notice is-${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}><ShieldCheck size={18} aria-hidden="true" /><span>{notice.message}</span></div>;
  // Card payment can close while a buyer is paying: what happened to their money stays on screen.
  if (!view?.available) return noticeBox ? <div className={styles.panel} data-testid="merchandise-purchase">{noticeBox}</div> : null;
  const Heading = `h${headingLevel}` as const;
  return (
    <div className={styles.panel} data-testid="merchandise-purchase">
      {!unconfirmed && view.orders.length > 0 && (
        <>
          <Heading>Your merchandise orders</Heading>
          <ul className={styles.orders}>
            {view.orders.map((candidate) => (
              <li className={styles.order} key={candidate.id}>
                <ul>{candidate.lines.map((line, index) => <li key={index}>{line.quantity} × {line.productName} {line.variantLabel}</li>)}</ul>
                <p><strong>{candidate.statusWord}</strong> · <Money cents={candidate.totalCents} /></p>
                {candidate.confirming && <p role="status">A card payment is being confirmed. Do not pay again.</p>}
                {candidate.payable && (
                  <button type="button" className={`secondary-button ${styles.button}`} aria-pressed={orderId === candidate.id} disabled={busy} onClick={() => chooseOrder(candidate.id)}>
                    Pay for this order by card
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {!unconfirmed && offer && (
        <PublicMerchandiseStep
          offer={offer}
          selection={selection}
          onChange={chooseCart}
          heading="Buy merchandise"
          lead="Paid by card, separately from your registration. Your registration balance is not charged."
          headingId={`merchandise-buy-${instanceId}`}
          headingLevel={headingLevel}
        />
      )}
      {!unconfirmed && quoteError && <p className="form-error" role="alert">{quoteError}</p>}
      {noticeBox}
      {unconfirmed && <div className="public-square-notice is-pending" role="status"><ShieldCheck size={18} aria-hidden="true" /><span>{unconfirmed.message}</span></div>}
      {target && (
        <>
          {target.feeCents > 0 && <p className={styles.note}>Includes a <Money cents={target.feeCents} /> card processing fee.</p>}
          <p className={styles.total}><span>Total to pay now</span><Money cents={target.totalCents} /></p>
          {!unconfirmed && (
            <>
              <SquareScript
                key={loadAttempt}
                src={retryUrl ?? view.square.scriptUrl}
                nonce={nonce}
                onReady={() => { setSdkReady(true); setScriptFailed(false); }}
                onError={() => setScriptFailed(true)}
              />
              {!cardReady && !cardFailed && !scriptFailed && <p className={styles.note} role="status">Loading secure card form…</p>}
              <div aria-label="Card details" className="public-square-card-frame" id={containerId} role="group" tabIndex={-1} />
              {(cardFailed || scriptFailed) && (
                <>
                  <p className="form-error" role="alert">The secure card form could not load. Turn off any content blocker for this page, then try again.</p>
                  <button type="button" className={`secondary-button ${styles.button}`} disabled={busy} onClick={retryCardForm}>Try again</button>
                </>
              )}
            </>
          )}
          <button type="button" className="public-square-pay-button" disabled={(!unconfirmed && !cardReady) || busy} onClick={() => void pay()}>
            {busy ? <><LoaderCircle size={17} className="is-spinning" aria-hidden="true" /> Confirming with Square…</> : <><ShieldCheck size={17} aria-hidden="true" /> {unconfirmed ? "Try again" : "Pay"} <span translate="no">{formatCents(target.totalCents)}</span></>}
          </button>
        </>
      )}
    </div>
  );
}

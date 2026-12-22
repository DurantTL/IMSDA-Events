"use client";

import { LoaderCircle, ShieldCheck } from "lucide-react";
import Script from "next/script";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Money } from "@/components/exact-value";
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

type Target = { orderId: string; totalCents: number; feeCents: number } | { orderId: null; totalCents: number; feeCents: number };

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
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "pending"; message: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(endpoint, { cache: "no-store" });
      const body = await response.json() as MerchandiseCardView;
      setView(response.ok ? body : { available: false });
    } catch {
      setView({ available: false });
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
    void submitJson(endpoint, { action: "quote", lines }, { idempotent: true }).then((response) => {
      if (!active) return;
      const body = response.unavailable ? null : response.body as { quote?: { totalCents: number; feeCents: number }; message?: string };
      if (response.unavailable || !response.ok || !body?.quote) {
        setQuote(null);
        setQuoteError(response.unavailable ? unavailableMessage(response) : body?.message ?? "The price could not be checked.");
        return;
      }
      setQuoteError("");
      setQuote({ ...body.quote, forCart: cartKey });
    });
    return () => { active = false; };
  }, [cartKey, endpoint]);

  const order = view?.available ? view.orders.find((candidate) => candidate.id === orderId) : undefined;
  const target: Target | null = order?.payable
    ? { orderId: order.id, totalCents: order.payable.totalCents, feeCents: order.payable.feeCents }
    : cart.length > 0 && quote?.forCart === cartKey
      ? { orderId: null, totalCents: quote.totalCents, feeCents: quote.feeCents }
      : null;
  const square = view?.available ? view.square : null;
  const cardNeeded = Boolean(target);

  useEffect(() => {
    if (!cardNeeded || !sdkReady || !square || !window.Square || cardRef.current) return;
    let active = true;
    let card: Card | null = null;
    void (async () => {
      try {
        const payments = await window.Square!.payments(square.applicationId, square.locationId);
        card = await payments.card() as unknown as Card;
        await card.attach(`#${containerId}`);
        if (!active) { void card.destroy?.(); return; }
        cardRef.current = card;
        setCardReady(true);
      } catch {
        void card?.destroy?.();
        if (active) setCardFailed(true);
      }
    })();
    return () => {
      active = false;
      if (cardRef.current) void cardRef.current.destroy?.();
      cardRef.current = null;
      setCardReady(false);
    };
  }, [cardNeeded, containerId, sdkReady, square]);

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
    if (!view?.available || !target || busy || !cardRef.current) return;
    setBusy(true);
    setNotice(null);
    try {
      if (!attemptRef.current.sourceId) {
        const tokenized = await cardRef.current.tokenize({
          amount: (target.totalCents / 100).toFixed(2),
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
        expectedTotalCents: target.totalCents,
        ...(target.orderId ? { orderId: target.orderId } : { lines: cart }),
      }, { idempotent: true });
      if (response.unavailable) {
        setNotice({ tone: "pending", message: unavailableMessage(response) });
        return;
      }
      const body = response.body as { payment?: { status: string; message: string }; message?: string; retryable?: boolean };
      if (!response.ok || !body.payment) {
        // A timeout may still be running at Square: keep the key and the card token so trying again is safe.
        if (!body.retryable && response.status !== 0) resetAttempt();
        setNotice({ tone: body.retryable ? "pending" : "error", message: body.message ?? "The payment could not be completed. Try again." });
        if (!body.retryable && response.status === 409) { setQuote(null); setSelection({}); }
        await load();
        return;
      }
      resetAttempt();
      setNotice({ tone: body.payment.status === "SUCCEEDED" ? "success" : body.payment.status === "FAILED" ? "error" : "pending", message: body.payment.message });
      setSelection({});
      setOrderId(null);
      await load();
    } catch {
      setNotice({ tone: "pending", message: "The payment result was not confirmed. It is safe to try again; you will not be charged twice." });
    } finally {
      setBusy(false);
    }
  }

  if (!view?.available) return null;
  const Heading = `h${headingLevel}` as const;
  return (
    <div className={styles.panel} data-testid="merchandise-purchase">
      {view.orders.length > 0 && (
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
      {offer && (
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
      {quoteError && <p className="form-error" role="alert">{quoteError}</p>}
      {notice && <div className={`public-square-notice is-${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}><ShieldCheck size={18} aria-hidden="true" /><span>{notice.message}</span></div>}
      {target && (
        <>
          {target.feeCents > 0 && <p className={styles.note}>Includes a <Money cents={target.feeCents} /> card processing fee.</p>}
          <p className={styles.total}><span>Total to pay now</span><Money cents={target.totalCents} /></p>
          <Script src={view.square.scriptUrl} nonce={nonce} onReady={() => setSdkReady(true)} onError={() => setCardFailed(true)} />
          <div id={containerId} className="public-square-card-frame" />
          {cardFailed && <p className="form-error" role="alert">The secure card form could not load. Turn off any content blocker for this page, then reload.</p>}
          <button type="button" className="public-square-pay-button" disabled={!cardReady || busy} onClick={() => void pay()}>
            {busy ? <><LoaderCircle size={17} className="is-spinning" aria-hidden="true" /> Confirming with Square…</> : <><ShieldCheck size={17} aria-hidden="true" /> Pay <span translate="no">{formatCents(target.totalCents)}</span></>}
          </button>
        </>
      )}
    </div>
  );
}

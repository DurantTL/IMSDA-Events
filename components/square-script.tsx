"use client";

import Script from "next/script";
import { useEffect, useRef } from "react";

export const SQUARE_LOAD_TIMEOUT_MS = 20_000;

/**
 * A time limit on one Square call. A call that never answers (a blocker or the network holding a frame open) is a
 * failure, not a wait. Whatever arrives after the limit goes to `discard`, so a late card form never appears.
 */
export function squareCall<T>(call: T | PromiseLike<T>, discard?: (late: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let expired = false;
    const timer = window.setTimeout(() => {
      expired = true;
      reject(new Error("Square took too long to load."));
    }, SQUARE_LOAD_TIMEOUT_MS);
    Promise.resolve(call).then(
      (value) => {
        window.clearTimeout(timer);
        if (expired) discard?.(value);
        else resolve(value);
      },
      (error: unknown) => { window.clearTimeout(timer); reject(error); },
    );
  });
}

export function destroySquare(method: { destroy?(): unknown } | null) {
  // Destroying something Square already tore down rejects; there is nothing to do about that.
  if (method?.destroy) void Promise.resolve(method.destroy()).catch(() => undefined);
}

/** Attaches a card or wallet within the limit; one that fails or finishes late is destroyed. */
export async function attachSquare<T extends { attach(selector: string): Promise<void>; destroy?(): unknown }>(method: T, selector: string) {
  try {
    await squareCall(method.attach(selector), () => destroySquare(method));
  } catch (error) {
    destroySquare(method);
    throw error;
  }
  return method;
}

const squarePresent = () => typeof window !== "undefined" && Boolean((window as { Square?: unknown }).Square);

// One counter for the whole page, so two payment forms never ask for the same retry address.
let retries = 0;

/**
 * The address to ask for on "Try again" after the script failed: a different URL every time, because a browser does not
 * send a new request for a changed #fragment. Null when Square has arrived, so it is never loaded a second time.
 */
export function squareRetryUrl(scriptUrl: string): string | null {
  if (squarePresent()) return null;
  const url = new URL(scriptUrl);
  retries += 1;
  url.searchParams.set("retry", String(retries));
  return url.toString();
}

/**
 * The one way a page loads Square's payment script. Several payment forms can be on one page and the script loader
 * tells only one of them when it arrives, so each also watches for `window.Square`, and says it failed if nothing
 * has arrived after a while. A script that arrives later still counts.
 */
export function SquareScript({ src, id, nonce, onReady, onError }: {
  src: string;
  id?: string;
  nonce?: string;
  onReady: () => void;
  onError: () => void;
}) {
  const callbacks = useRef({ onReady, onError });
  useEffect(() => { callbacks.current = { onReady, onError }; });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const startedAt = Date.now();
    let gaveUp = false;
    const check = () => {
      if (squarePresent()) {
        window.clearInterval(timer);
        callbacks.current.onReady();
      } else if (!gaveUp && Date.now() - startedAt >= SQUARE_LOAD_TIMEOUT_MS) {
        gaveUp = true;
        callbacks.current.onError();
      }
    };
    const timer = window.setInterval(check, 250);
    check();
    return () => window.clearInterval(timer);
  }, [src]);

  return <Script id={id} nonce={nonce} src={src} strategy="afterInteractive" onReady={() => callbacks.current.onReady()} onError={() => {
    // A late error says nothing once another request has delivered Square, or after this loader is gone.
    if (mounted.current && !squarePresent()) callbacks.current.onError();
  }} />;
}

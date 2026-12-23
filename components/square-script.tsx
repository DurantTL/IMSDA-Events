"use client";

import Script from "next/script";
import { useEffect, useRef } from "react";

export const SQUARE_LOAD_TIMEOUT_MS = 20_000;

const squarePresent = () => typeof window !== "undefined" && Boolean((window as { Square?: unknown }).Square);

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

  return <Script id={id} nonce={nonce} src={src} strategy="afterInteractive" onReady={() => callbacks.current.onReady()} onError={() => callbacks.current.onError()} />;
}

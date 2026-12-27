"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Counts signed-in page use. Mounted only in the signed-in layouts and pages. It sends the path alone (no query string)
 * to `/api/page-use`, which turns it into a route pattern. Nothing is stored in the browser, and nothing is sent when
 * the browser signals Global Privacy Control or Do Not Track.
 */
export function sendPageUse(hit: { error?: boolean; ttfbMs?: number } = {}) {
  if (typeof window === "undefined") return;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (nav.globalPrivacyControl === true || nav.doNotTrack === "1") return;
  try {
    const body = JSON.stringify({ path: window.location.pathname, ...(hit.error ? { error: true } : {}), ...(hit.ttfbMs === undefined ? {} : { ttfbMs: hit.ttfbMs }) });
    if (!navigator.sendBeacon?.("/api/page-use", new Blob([body], { type: "text/plain" }))) {
      void fetch("/api/page-use", { method: "POST", body, headers: { "Content-Type": "text/plain" }, keepalive: true, credentials: "same-origin" }).catch(() => undefined);
    }
  } catch {
    // Measuring must never get in the way of the page.
  }
}

let timedLoadSent = false;

/** The time to first byte, only for the page this document actually loaded, and only once. */
function loadTime(pathname: string): number | undefined {
  if (timedLoadSent) return undefined;
  const entry = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (!entry || !(entry.responseStart > 0) || !URL.canParse(entry.name) || new URL(entry.name).pathname !== pathname) return undefined;
  timedLoadSent = true;
  return Math.min(120_000, Math.round(entry.responseStart));
}

export function PageUseBeacon() {
  const pathname = usePathname();
  useEffect(() => {
    sendPageUse({ ttfbMs: loadTime(window.location.pathname) });
  }, [pathname]);
  return null;
}

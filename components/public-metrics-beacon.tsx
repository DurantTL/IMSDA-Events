"use client";

import { useEffect, useLayoutEffect } from "react";
import { usePathname } from "next/navigation";
import { useReportWebVitals } from "next/web-vitals";
import { campaignDimension, firstPathSegment, isStaffWorkspacePath, vitalNames, type BeaconMetric } from "@/modules/public-metrics/domain";

/**
 * The one first-party analytics beacon for public pages (#111). It sends a metric name and an allowlisted dimension to
 * `/api/public-metrics` with `navigator.sendBeacon`: no cookie, no identifier, no third-party script, and no address,
 * page address or query string. Three hits carry short normalized text (#1560): the referring site's host, the utm
 * campaign tags, and a search that found nothing. It does nothing at all when the browser signals Global Privacy Control or Do Not Track.
 * The server re-checks everything it is sent.
 */
export type BeaconHit = { metric: BeaconMetric; dimension?: string };

export function measuringAllowed() {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return nav.globalPrivacyControl !== true && navigator.doNotTrack !== "1";
}

/** Sends one hit. A `text/plain` body keeps it a simple request; the server reads it as JSON. */
export function sendHit(hit: BeaconHit) {
  if (!measuringAllowed()) return;
  try {
    const body = JSON.stringify(hit.dimension === undefined ? { metric: hit.metric } : { metric: hit.metric, dimension: hit.dimension });
    if (!navigator.sendBeacon?.("/api/public-metrics", new Blob([body], { type: "text/plain" }))) {
      void fetch("/api/public-metrics", { method: "POST", body, headers: { "Content-Type": "text/plain" }, keepalive: true, credentials: "omit" }).catch(() => undefined);
    }
  } catch {
    // Measuring must never get in the way of the page.
  }
}

/** Sends one page count (#1560): the path only (no query string, no hash). The server turns it into a route pattern and drops the path. */
export function sendPageHit(hit: { landing?: boolean; notFound?: boolean; ttfbMs?: number }) {
  if (!measuringAllowed() || typeof window === "undefined") return;
  const path = window.location.pathname;
  if (isStaffWorkspacePath(path)) return;
  try {
    const nav = navigator as Navigator & { webdriver?: boolean };
    const body = JSON.stringify({ path, ...(hit.landing ? { landing: true } : {}), ...(hit.notFound ? { notFound: true } : {}), ...(hit.ttfbMs === undefined ? {} : { ttfbMs: hit.ttfbMs }), ...(nav.webdriver ? { automated: true } : {}) });
    if (!navigator.sendBeacon?.("/api/public-metrics/page", new Blob([body], { type: "text/plain" }))) {
      void fetch("/api/public-metrics/page", { method: "POST", body, headers: { "Content-Type": "text/plain" }, keepalive: true, credentials: "omit" }).catch(() => undefined);
    }
  } catch {
    // Measuring must never get in the way of the page.
  }
}

/** The time to first byte of this page load in whole milliseconds, or undefined when the browser cannot say. */
export function pageLoadTtfb(): number | undefined {
  const navigation = typeof performance !== "undefined" ? (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined) : undefined;
  return navigation && navigation.responseStart > 0 ? Math.round(navigation.responseStart) : undefined;
}

let pageLoadCounted = false;
/** The path the missing-page notice was shown for: its view is not sent, so a missing page counts once (as not found). */
let notFoundPath: string | null = null;
/** Test hook: forget that this page load was counted. */
export function resetPageHitsForTests() { pageLoadCounted = false; notFoundPath = null; }

export function PublicMetricsBeacon({ hits = [], notFound = false }: { hits?: BeaconHit[]; notFound?: boolean }) {
  const hitKey = JSON.stringify(hits);

  // A layout effect runs before every ordinary effect of the same render, so the view count in the root layout sees this flag.
  useLayoutEffect(() => {
    if (notFound) notFoundPath = window.location.pathname;
  }, [notFound]);

  useEffect(() => {
    for (const hit of JSON.parse(hitKey) as BeaconHit[]) sendHit(hit);
  }, [hitKey]);

  useEffect(() => {
    // The staff workspace is never measured, not even its missing pages.
    if (notFound && !isStaffWorkspacePath(window.location.pathname)) {
      sendHit({ metric: "NOT_FOUND", dimension: firstPathSegment(window.location.pathname) });
      sendPageHit({ notFound: true });
    }
  }, [notFound]);

  useEffect(() => {
    // A failed image: only whether it was ours or someone else's, never its address.
    function onError(event: Event) {
      const target = event.target;
      if (!(target instanceof HTMLImageElement)) return;
      if (isStaffWorkspacePath(window.location.pathname)) return;
      let external = true;
      try {
        external = new URL(target.currentSrc || target.src, window.location.href).origin !== window.location.origin;
      } catch {
        external = true;
      }
      sendHit({ metric: "IMAGE_ERROR", dimension: external ? "external" : "same-origin" });
    }
    window.addEventListener("error", onError, true);
    return () => window.removeEventListener("error", onError, true);
  }, []);

  return null;
}

const reportedVitals = new Set<string>();
/** The page the visit began on. Web vitals describe that page load, so this, not wherever the visitor has since navigated, decides whether they count. */
let landingPath: string | null = null;

/**
 * The web-vitals callback, at module scope so its identity never changes: Next registers the listeners again whenever
 * the callback changes and never removes them. Each measure is reported once per page load, and never from the staff workspace.
 */
export function reportVital(metric: { name: string; rating?: string }) {
  if (!(vitalNames as readonly string[]).includes(metric.name)) return;
  if (typeof window === "undefined" || isStaffWorkspacePath(landingPath ?? window.location.pathname)) return;
  const { rating } = metric;
  if (rating !== "good" && rating !== "needs-improvement" && rating !== "poor") return;
  if (reportedVitals.has(metric.name)) return;
  reportedVitals.add(metric.name);
  sendHit({ metric: "WEB_VITAL", dimension: `${metric.name}:${rating}` });
}

/** Test hook: forget the landing page and the measures already sent. */
export function resetVitalsForTests() {
  sourcesSent = false;
  pageLoadCounted = false;
  notFoundPath = null;
  landingPath = null;
  reportedVitals.clear();
}

let sourcesSent = false;

/**
 * Where this visit came from (#1560), sent once per page load, from the landing page only: the referring site's host,
 * and the utm_source, utm_medium and utm_campaign tags (nothing else from the address). Skipped when the visitor opted
 * out, on the staff workspace, for a reload or back/forward, and for a referrer on this same site. Nothing is stored in
 * the browser. The server cleans and checks both values again.
 */
export function sendLandingSources() {
  if (sourcesSent || typeof window === "undefined" || !measuringAllowed()) return;
  sourcesSent = true;
  if (isStaffWorkspacePath(window.location.pathname)) return;
  const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (navigation?.type === "reload" || navigation?.type === "back_forward") return;
  try {
    const referrer = document.referrer ? new URL(document.referrer) : null;
    if (referrer && (referrer.protocol === "http:" || referrer.protocol === "https:") && referrer.origin !== window.location.origin) {
      sendHit({ metric: "REFERRER_SITE", dimension: referrer.hostname });
    }
  } catch {
    // An unreadable referrer is simply not counted.
  }
  const query = new URLSearchParams(window.location.search);
  const dimension = campaignDimension(query.get("utm_source"), query.get("utm_medium"), query.get("utm_campaign"));
  if (dimension) sendHit({ metric: "CAMPAIGN_VISIT", dimension });
}

/** Mounted once, in the root layout, so the listeners are registered once for the whole visit. */
export function PublicWebVitals() {
  // Remembered once, at the first render of the visit (the layout never remounts on client navigation).
  useEffect(() => { landingPath ??= window.location.pathname; sendLandingSources(); }, []);
  useReportWebVitals(reportVital);
  const pathname = usePathname();
  useEffect(() => {
    // One count per page shown. The first one in a page load is a visit and carries that load's time to first byte; a
    // reload or back/forward still counts as a view but not as a new visit.
    const first = !pageLoadCounted;
    pageLoadCounted = true;
    const navigation = first ? (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined) : undefined;
    const repeat = navigation?.type === "reload" || navigation?.type === "back_forward";
    if (notFoundPath !== null && notFoundPath === window.location.pathname) return;
    notFoundPath = null;
    sendPageHit({ landing: first && !repeat, ttfbMs: first ? pageLoadTtfb() : undefined });
  }, [pathname]);
  return null;
}

/* ------------------------------------------------------------------ Search with no results (#1560) */

/** The term the document loaded with (undefined until the first mount), the latest term waiting to be sent, and what was sent. All in memory. */
let loadedTerm: string | null | undefined;
let pendingTerm: string | null = null;
const sentTerms = new Set<string>();
let noResultListeners = false;
let noResultMounted = 0;

/** Sends the final term once per document. Skipped for a reload or back/forward while the term is still the one the page loaded with. */
function flushNoResultTerm() {
  const term = pendingTerm;
  if (!term || sentTerms.has(term)) return;
  const navigation = typeof performance !== "undefined" ? (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined) : undefined;
  if ((navigation?.type === "reload" || navigation?.type === "back_forward") && term === loadedTerm) return;
  sentTerms.add(term);
  sendHit({ metric: "SEARCH_NO_RESULTS", dimension: term });
}

/** Test hook: forget everything this document remembered about no-result searches. */
export function resetNoResultForTests() {
  loadedTerm = undefined;
  pendingTerm = null;
  sentTerms.clear();
  noResultMounted = 0;
}

/**
 * A search on the events list that showed no events (#1560). The page gives the cleaned term, or null when the visitor
 * saw results. Typing changes the term as it goes, so only the latest one is kept, and it is sent once, when the page
 * is hidden or closed or the visitor leaves the events list: a term replaced by a later one is never sent.
 */
export function NoResultSearchBeacon({ term }: { term: string | null }) {
  useEffect(() => {
    if (loadedTerm === undefined) loadedTerm = term;
    pendingTerm = term;
  }, [term]);

  useEffect(() => {
    noResultMounted += 1;
    if (!noResultListeners) {
      noResultListeners = true;
      window.addEventListener("pagehide", flushNoResultTerm);
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushNoResultTerm(); });
    }
    return () => {
      noResultMounted -= 1;
      // Leaving the events list sends its last term. Checked on the next tick so a development double mount never counts as leaving.
      setTimeout(() => { if (noResultMounted === 0) flushNoResultTerm(); }, 0);
    };
  }, []);

  return null;
}

"use client";

import { useEffect, useRef } from "react";

/**
 * Opens the browser's print window once, right after "Record and print" brings the person back with the numbers (#2052).
 * The marker is taken out of the address first, so a refresh or the layout and logo links do not print again.
 */
export function CertificateAutoPrint() {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("printed")) return;
    started.current = true;
    url.searchParams.delete("printed");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    window.setTimeout(() => window.print(), 300);
  }, []);
  return null;
}

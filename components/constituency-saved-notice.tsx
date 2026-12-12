"use client";

import { useEffect, useRef } from "react";
import { FormMessage } from "@/components/form-message";
import styles from "@/components/constituency-session.module.css";

/**
 * What just happened to the delegate list (#2047), shown after an add, edit or remove sends staff back to the list. It is a
 * polite status message, takes focus once so a keyboard or screen reader user lands on it, and drops its parameters from the
 * address so a reload or a shared link does not repeat it.
 */
export function ConstituencySavedNotice({ message }: { message: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const url = new URL(window.location.href);
    if (url.searchParams.has("saved") || url.searchParams.has("cleared")) {
      url.searchParams.delete("saved");
      url.searchParams.delete("cleared");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);
  return (
    <div className={styles.savedNotice} ref={ref} tabIndex={-1}>
      <FormMessage message={message} tone="success" />
    </div>
  );
}

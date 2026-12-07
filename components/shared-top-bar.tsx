"use client";

import Link from "next/link";
import { Menu, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import styles from "@/components/shared-top-bar.module.css";

/** One tab in the bar. `current` sets aria-current ("page" on the page itself, "location" for a page inside that section). */
export type SharedTopBarLink = {
  label: string;
  href: string;
  current?: "page" | "location";
  /** A plain `<a>` instead of the client router (a page with its own Content-Security-Policy, such as /calendar, #1212). */
  plain?: boolean;
};

/**
 * The one top bar (three headers instead of seven, Dec 7, 2026). The public site, sign-in and registration pages use it
 * through `PublicSiteBar`; the account shell (family account, club portal, Area Coordinator) reuses it with its own props.
 * It draws no content of its own: everything that differs between shells comes in as a prop.
 *
 * Left to right: `brand` (the BrandLink) and `brandAddon` (a small pill beside it), then the tabs (`links`), then `help`
 * (the "Help" button) and `account` (Sign in, Sign out or Your account). Up to 760px wide the tabs and `account` move
 * into a panel under the bar that the "Menu" button opens; `help` stays in the bar as an icon with the name "Help".
 * The `<header>` is the page's banner landmark; each page passes at most one bar.
 */
export function SharedTopBar({
  brand,
  brandAddon,
  navLabel = "Explore",
  links = [],
  help,
  account,
  menuLabel = "Menu",
}: {
  brand: ReactNode;
  brandAddon?: ReactNode;
  /** The name of the tabs' `<nav>` landmark. */
  navLabel?: string;
  links?: readonly SharedTopBarLink[];
  help?: ReactNode;
  account?: ReactNode;
  menuLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const hasPanel = links.length > 0 || Boolean(account);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className={styles.bar} data-shared-top-bar="">
      <div className={styles.inner}>
        <div className={styles.brand}>
          {brand}
          {brandAddon}
        </div>
        <div className={styles.panel} data-open={open ? "true" : "false"} id={panelId}>
          {links.length > 0 && (
            <nav aria-label={navLabel} className={styles.nav} onClick={() => setOpen(false)}>
              {links.map((link) => {
                const mark = link.current ? ({ "aria-current": link.current } as const) : {};
                return link.plain
                  ? <a key={link.href} href={link.href} {...mark}>{link.label}</a>
                  : <Link key={link.href} href={link.href} {...mark}>{link.label}</Link>;
              })}
            </nav>
          )}
          {account && <div className={styles.account}>{account}</div>}
        </div>
        {help && <div className={styles.help}>{help}</div>}
        {hasPanel && (
          <button
            aria-controls={panelId}
            aria-expanded={open}
            className={`secondary-button ${styles.menuButton}`}
            onClick={() => setOpen((value) => !value)}
            ref={menuButton}
            type="button"
          >
            {open ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
            <span>{menuLabel}</span>
          </button>
        )}
      </div>
    </header>
  );
}

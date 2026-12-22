"use client";

import Link from "next/link";
import { ExternalLink, Menu, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { openDialogCount } from "@/components/use-accessible-dialog";
import styles from "@/components/shared-top-bar.module.css";

/** The id the "Skip to main content" link points at: an anchor at the end of the bar, so it works whether the page's `<main>` wraps the bar or follows it. */
export const MAIN_CONTENT_ID = "main-content";

/** One tab in the bar. `current` sets aria-current ("page" on the page itself, "location" for a page inside that section). */
export type SharedTopBarLink = {
  label: string;
  href: string;
  current?: "page" | "location";
  /** A plain `<a>` instead of the client router (a page with its own Content-Security-Policy, such as /calendar, #1212). */
  plain?: boolean;
  /** An address on another site: a plain link that opens in a new tab (the event website menu, #2288). */
  external?: boolean;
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
  shell = false,
  wrap = false,
}: {
  brand: ReactNode;
  brandAddon?: ReactNode;
  /** The name of the tabs' `<nav>` landmark. */
  navLabel?: string;
  links?: readonly SharedTopBarLink[];
  help?: ReactNode;
  account?: ReactNode;
  menuLabel?: string;
  /** The account shell (family account, club portal, Area Coordinator): its `account` slot draws its own buttons, so the public session-link look is not applied to it. */
  shell?: boolean;
  /** Let long tabs wrap onto more lines (tabs staff name themselves, as on an event website, #2288). */
  wrap?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const hasPanel = links.length > 0 || Boolean(account);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The Help popup (or any dialog) opened over the phone menu owns this Escape; the menu stays open until the next one.
      if (event.defaultPrevented || openDialogCount() > 0 || document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
      setOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const tabs = (className: string) => links.length > 0 && (
    <nav aria-label={navLabel} className={className} onClick={() => setOpen(false)}>
      {links.map((link, index) => {
        const mark = link.current ? ({ "aria-current": link.current } as const) : {};
        const key = `${index}-${link.href}`;
        if (link.external) {
          return (
            <a key={key} href={link.href} target="_blank" rel="noopener noreferrer">
              {link.label} <ExternalLink aria-hidden="true" size={14} /><span className="sr-only"> (opens in a new tab)</span>
            </a>
          );
        }
        return link.plain
          ? <a key={key} href={link.href} {...mark}>{link.label}</a>
          : <Link key={key} href={link.href} {...mark}>{link.label}</Link>;
      })}
    </nav>
  );

  // DOM order = screen order at both widths, so Tab follows what the eye sees. Wide: logo, tabs, Help, account. Phone: logo,
  // Help, Menu, then the open panel right after its button. The tabs are drawn twice (the wide copy and the phone panel copy);
  // CSS shows one, and the hidden copy is `display: none`, so it is neither read nor tabbed to.
  return (
    <header className={styles.bar} data-shared-top-bar="" data-wrap={wrap ? "" : undefined}>
      <a className={`skip-link ${styles.skip}`} href={`#${MAIN_CONTENT_ID}`}>Skip to main content</a>
      <div className={styles.inner}>
        <div className={styles.brand}>
          {brand}
          {brandAddon}
        </div>
        {tabs(styles.nav)}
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
        <div className={styles.panel} data-open={open ? "true" : "false"} id={panelId}>
          {tabs(styles.panelNav)}
          {account && <div className={styles.account} data-shell={shell ? "" : undefined}>{account}</div>}
        </div>
      </div>
      <span id={MAIN_CONTENT_ID} tabIndex={-1} />
    </header>
  );
}

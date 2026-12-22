"use client";

import { ChevronDown, ExternalLink, Menu, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MAIN_CONTENT_ID } from "@/components/shared-top-bar";
import { openDialogCount } from "@/components/use-accessible-dialog";
import type { EventWebsiteLink } from "@/modules/events/website";
import styles from "@/components/event-website-header.module.css";

/** Draws one menu link. Outside links open in a new tab and say so. */
export function EventWebsiteMenuAnchor({ link }: { link: EventWebsiteLink }) {
  if (link.external) {
    return (
      <a href={link.href} target="_blank" rel="noopener noreferrer">
        {link.label} <ExternalLink aria-hidden="true" size={14} /><span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  return <a href={link.href} aria-current={link.current}>{link.label}</a>;
}

const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Keeps the menu on one line: the links that do not fit are hidden in the row and counted, so the "More" menu can list
 * them. Widths are read from the page, so it follows the event's fonts and the window.
 */
function useMenuOverflow(links: EventWebsiteLink[]) {
  const nav = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [overflow, setOverflow] = useState(0);

  useBrowserLayoutEffect(() => {
    const host = nav.current;
    const row = list.current;
    if (!host || !row) return;
    const fit = () => {
      // Hidden below the menu breakpoint: nothing to measure until it shows again. A shown menu with no room still
      // counts, so its links move into the menu button.
      if (getComputedStyle(host).display === "none") return;
      const items = Array.from(row.querySelectorAll<HTMLLIElement>(":scope > li[data-item]"));
      const more = row.querySelector<HTMLLIElement>(":scope > li[data-more]");
      if (!more) return;
      items.forEach((item) => { item.hidden = false; });
      more.hidden = true;
      host.dataset.measured = "";
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      const widths = items.map((item) => item.getBoundingClientRect().width);
      const available = host.clientWidth;
      let shown = items.length;
      if (widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, items.length - 1) > available) {
        more.hidden = false;
        let used = more.getBoundingClientRect().width;
        shown = 0;
        while (shown < widths.length && used + gap + widths[shown]! <= available) {
          used += gap + widths[shown]!;
          shown += 1;
        }
      }
      items.forEach((item, index) => { item.hidden = index >= shown; });
      setOverflow(items.length - shown);
    };
    fit();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(host);
    void document.fonts?.ready.then(fit);
    return () => observer?.disconnect();
  }, [links]);

  return { nav, list, overflow };
}

/** The markup and behavior of the event website's header (#2288, #2322). `EventWebsiteHeader` supplies the slots. */
export function EventWebsiteHeaderBar({ eventName, logo, links, register, help, account, homeHref }: {
  eventName: string;
  logo: { src: string; alt: string } | undefined;
  links: EventWebsiteLink[];
  register: { label: string; href: string } | null;
  help: ReactNode;
  account: ReactNode;
  homeHref: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const panelId = useId();
  const moreId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const moreItem = useRef<HTMLLIElement>(null);
  const { nav, list, overflow } = useMenuOverflow(links);
  const overflowed = overflow > 0 ? links.slice(links.length - overflow) : [];
  const moreShown = moreOpen && overflow > 0;
  // With no link in the row, the button is the whole menu and says so.
  const moreLabel = overflow > 0 && overflow === links.length ? "Menu" : "More";

  const close = useCallback(() => {
    setMenuOpen(false);
    setMoreOpen(false);
  }, []);

  useEffect(() => {
    if (!menuOpen && !moreShown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The Help popup (or any dialog) opened over the menu owns this Escape.
      if (event.defaultPrevented || openDialogCount() > 0 || document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
      (moreShown ? moreButton : menuButton).current?.focus();
      close();
    };
    const onPointer = (event: PointerEvent) => {
      if (moreShown && event.target instanceof Node && !moreItem.current?.contains(event.target)) setMoreOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [close, menuOpen, moreShown]);

  const registerLink = (className: string) => register && (
    <a className={`${styles.register} ${className}`} href={register.href}>{register.label}</a>
  );
  const items = links.map((link, index) => <li data-item="" key={`${index}-${link.href}`}><EventWebsiteMenuAnchor link={link} /></li>);

  return (
    <header className={styles.header} data-event-website-header="">
      <a className={`skip-link ${styles.skip}`} href={`#${MAIN_CONTENT_ID}`}>Skip to main content</a>
      <div className={styles.inner}>
        <a className={styles.brand} href={homeHref}>
          {logo && (
            // eslint-disable-next-line @next/next/no-img-element -- the event's own upload, served by the asset route
            <img className={styles.logo} src={logo.src} alt={logo.alt} />
          )}
          <span className={styles.name}>{eventName}</span>
        </a>
        {links.length > 0 && (
          <nav aria-label="Event menu" className={styles.nav} ref={nav}>
            <ul className={styles.list} ref={list}>
              {items}
              <li
                className={styles.moreItem}
                data-more=""
                hidden
                onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMoreOpen(false); }}
                ref={(node) => { moreItem.current = node; }}
              >
                <button
                  aria-controls={moreId}
                  aria-expanded={moreShown}
                  className={`text-button ${styles.moreButton}`}
                  data-current={overflowed.some((link) => link.current) ? "" : undefined}
                  onClick={() => setMoreOpen((open) => !open)}
                  ref={moreButton}
                  type="button"
                >
                  {moreLabel} <ChevronDown aria-hidden="true" size={16} />
                </button>
                <ul className={styles.moreMenu} hidden={!moreShown} id={moreId} onClick={close}>
                  {overflowed.map((link, index) => <li key={`${index}-${link.href}`}><EventWebsiteMenuAnchor link={link} /></li>)}
                </ul>
              </li>
            </ul>
          </nav>
        )}
        {help && <div className={styles.help}>{help}</div>}
        {registerLink(styles.registerBar!)}
        <button
          aria-controls={panelId}
          aria-expanded={menuOpen}
          className={`secondary-button ${styles.menuButton}`}
          onClick={() => setMenuOpen((open) => !open)}
          ref={menuButton}
          type="button"
        >
          {menuOpen ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
          <span>Menu</span>
        </button>
        <div className={styles.panel} data-open={menuOpen ? "true" : "false"} id={panelId}>
          {links.length > 0 && (
            <nav aria-label="Event menu" className={styles.panelNav} onClick={close}>
              <ul>{links.map((link, index) => <li key={`${index}-${link.href}`}><EventWebsiteMenuAnchor link={link} /></li>)}</ul>
            </nav>
          )}
          {account && <div className={styles.account}>{account}</div>}
        </div>
        {registerLink(styles.registerEnd!)}
      </div>
      <span id={MAIN_CONTENT_ID} tabIndex={-1} />
    </header>
  );
}

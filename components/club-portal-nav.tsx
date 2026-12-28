"use client";

import { NavigationLink as Link } from "@/components/navigation-link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronDown, FileText, Home, LayoutGrid, MoreHorizontal, Users } from "lucide-react";
import { isAccountNavItemActive, type AccountNavItem } from "@/components/account-section-nav";
import { useUi } from "@/components/i18n/shared-words";
import { ClubPortalMenuDialog } from "@/components/club-portal-menu-dialog";
import { isPlainClick } from "@/components/more-launcher-model";
import { clubNavLinks } from "@/modules/club-rosters/nav-year-links";
import { clubPhoneBarSplit, clubSheetItems, type ClubPhoneBarKey } from "@/modules/club-rosters/portal-phone-bar";
import styles from "@/components/club-portal-nav.module.css";
import pillStyles from "@/components/club-portal-pills.module.css";

const rowFitsQuery = "(min-width: 1024px)";

const phoneIcons: Record<ClubPhoneBarKey, typeof Home> = {
  home: Home,
  roster: Users,
  events: CalendarDays,
  records: FileText,
  other: LayoutGrid,
};

/** Rough width of the strip (px): about 9px a letter at the tab font plus 28px padding. The measurement replaces it on mount. */
const ESTIMATED_ROOM = 900;
export function estimatedRowWidth(items: readonly { label: string }[]) {
  return items.reduce((sum, item) => sum + item.label.length * 9 + 28, 0);
}

type Props = {
  items: AccountNavItem[];
  label?: string;
  /** The club's base path (`/account/clubs/<id>`): the Home and Roster links carry a read-only `?year=` (#1112). */
  base?: string;
  /** The menu line's button: "Club menu" (default "Menu"). The button's accessible name adds the current tab. */
  menuLabel?: string;
  /** The menu's heading: the club's name where it is known, else the button's label. */
  menuTitle?: string;
  /** The club's own pages only: on a phone a bottom bar (Home, Roster, Events, Records, More) replaces the top line. Needs `base`. */
  phoneBar?: boolean;
};

/**
 * The club shell's navigation (#1319, #1641): every destination the role can open, in one of three forms that never
 * scroll sideways. With room it is the flat tab strip. Below 1024px, or when the strip would not fit (a ResizeObserver
 * compares its natural width with its line and sets `data-fit="tight"`), it is the menu line: the current tab and a menu
 * button that opens the full list. On a phone, club pages (`phoneBar`) get a bottom bar of plain links, with More for
 * the tabs the bar does not name. The links only mirror what the server already allowed for this role.
 */
export function ClubPortalNav(props: Props) {
  // useSearchParams needs a Suspense boundary; until it resolves the links are bare.
  return (
    <Suspense fallback={<ClubPortalNavView {...props} years={[]} />}>
      <ClubPortalNavWithYear {...props} />
    </Suspense>
  );
}

function ClubPortalNavWithYear(props: Props) {
  return <ClubPortalNavView {...props} years={useSearchParams().getAll("year")} />;
}

function ClubPortalNavView({
  items,
  label = "Club",
  base,
  menuLabel = "Menu",
  menuTitle,
  phoneBar = false,
  years,
}: Props & { years: string[] }) {
  const pathname = usePathname();
  const { w } = useUi();
  const lineRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLAnchorElement>(null);
  // Before the first measurement (and without scripts) a row that would clearly not fit starts as the menu line, so tabs are never cut off.
  const [tight, setTight] = useState(() => estimatedRowWidth(items) > ESTIMATED_ROOM);
  const [open, setOpen] = useState<"all" | "more" | null>(null);
  const titleId = useId();
  // The year rides on the links only; active state still compares each item's bare href.
  const hrefOf = new Map(clubNavLinks([...items, ...items.flatMap((item) => item.pills ?? [])], base ?? "", years).map(({ item, href }) => [item, href]));
  const split = useMemo(() => (phoneBar && base !== undefined ? clubPhoneBarSplit(items, base) : null), [phoneBar, base, items]);
  // A bar with only Home would be a lone button: keep the menu line on a phone then.
  const bar = split && split.bar.length > 1 ? split : null;
  const current = items.find((item) => isAccountNavItemActive(pathname, item)) ?? items[0];

  useEffect(() => {
    const line = lineRef.current;
    const list = listRef.current;
    if (!line || !list) return;
    const wide = window.matchMedia(rowFitsQuery);
    function measure() {
      if (!line || !list) return;
      // Below 1024px the stylesheet already shows the menu line; there is nothing to measure.
      if (!wide.matches) return;
      setTight(list.getBoundingClientRect().width > line.clientWidth);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    observer.observe(list);
    wide.addEventListener("change", measure);
    return () => {
      observer.disconnect();
      wide.removeEventListener("change", measure);
    };
  }, [items]);

  // A tab with pills is lit by its own page only here: its pill is listed beside it and carries the mark.
  const entries = (list: readonly AccountNavItem[]) =>
    list.map((item) => ({ key: item.href, label: item.label, href: hrefOf.get(item) ?? item.href, current: isAccountNavItemActive(pathname, { ...item, pills: undefined }) }));
  const close = () => setOpen(null);
  // The menu and the More sheet also list each tab's pills (Honors, Class tracking, Forms, Health), so every page stays reachable on a phone.
  const barTabs = useMemo(() => new Set(bar ? bar.bar.map((entry) => entry.item) : []), [bar]);
  const sheetEntries = (which: "all" | "more") => entries(which === "more" ? clubSheetItems(items, barTabs) : clubSheetItems(items));
  const pills = current.pills ?? [];
  // A tab with a pill row shows that row, and the pill carries the one "page"; its own mark says "true" (the current section).
  const tabMark = (item: AccountNavItem, active: boolean) => (!active ? undefined : (item.pills?.length ?? 0) > 1 ? "true" : "page");

  if (items.length === 0) return null;
  return (
    <div className={styles.nav} data-club-portal-nav data-fit={tight ? "tight" : "ok"} data-phone-bar={bar ? "on" : "off"}>
      <div className={styles.line} ref={lineRef}>
        <nav aria-label={label} className={styles.tabs}>
          <ul className={styles.list} ref={listRef}>
            {items.map((item) => (
              <li key={item.href}>
                <Link
                  aria-current={tabMark(item, isAccountNavItemActive(pathname, item))}
                  className={styles.link}
                  href={hrefOf.get(item) ?? item.href}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className={styles.menuline} data-club-portal-menu-line>
          {/* The strip is hidden while this line shows (and the reverse), so only one of them is in the accessibility tree. */}
          <span className={styles.current} aria-current={tabMark(current, isAccountNavItemActive(pathname, current))}>{current.label}</span>
          <button
            ref={menuButtonRef}
            type="button"
            className={`secondary-button ${styles.menuButton}`}
            aria-haspopup="dialog"
            aria-expanded={open === "all"}
            aria-label={w("{menu}, now on {page}", { menu: menuLabel, page: current.label })}
            onClick={() => setOpen("all")}
          >
            {menuLabel} <ChevronDown aria-hidden="true" size={16} />
          </button>
        </div>
      </div>
      {pills.length > 1 && (
        // The tab's second level: shown on every page of the tab, scrolls sideways when it does not fit.
        <nav aria-label={`${current.label} pages`} className={pillStyles.pills} data-club-portal-pills>
          <ul className={pillStyles.pillList}>
            {pills.map((pill) => (
              <li key={pill.href}>
                <Link aria-current={isAccountNavItemActive(pathname, pill) ? "page" : undefined} className={pillStyles.pill} href={hrefOf.get(pill) ?? pill.href}>
                  {pill.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {bar && (
        <nav className={styles.phoneBar} aria-label={`${label} mobile navigation`} data-club-phone-bar>
          {bar.bar.map(({ key, label: text, item }) => {
            const Icon = phoneIcons[key];
            // The strip and the menu line are hidden while the bar shows, so the bar's current item is the one "page".
            return (
              <Link key={item.href} className={styles.phoneItem} href={hrefOf.get(item) ?? item.href} aria-current={tabMark(item, isAccountNavItemActive(pathname, item))}>
                <Icon aria-hidden="true" size={22} /><span>{text}</span>
              </Link>
            );
          })}
          {bar.more.length > 0 && (
            <Link
              ref={moreRef}
              className={styles.phoneItem}
              href={base!}
              aria-haspopup="dialog"
              aria-expanded={open === "more"}
              aria-current={bar.more.some((item) => isAccountNavItemActive(pathname, item)) ? "true" : undefined}
              onClick={(event) => {
                // A plain click opens the sheet; a new-tab click still goes to the club home.
                if (!isPlainClick(event.nativeEvent)) return;
                event.preventDefault();
                setOpen("more");
              }}
            >
              <MoreHorizontal aria-hidden="true" size={22} /><span>More</span>
            </Link>
          )}
        </nav>
      )}
      {open && (
        <ClubPortalMenuDialog
          titleId={titleId}
          title={menuTitle ?? menuLabel}
          entries={sheetEntries(open === "more" && bar ? "more" : "all")}
          onClose={close}
          returnTo={open === "more" ? moreRef : menuButtonRef}
        />
      )}
    </div>
  );
}

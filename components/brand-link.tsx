"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import Image from "next/image";
import { BRAND_SYMBOL_PATH } from "@/lib/brand";
import { useBranding } from "@/components/branding-provider";
import { GuardedLink } from "@/components/guarded-link";
import { NavigationLink } from "@/components/navigation-link";
import styles from "@/components/brand-link.module.css";

/** Every logo or wordmark goes to the public calendar (#1496), except on public discovery pages (#1561). */
export const BRAND_LINK_HREF = "/calendar";
/** The public discovery pages (home, events, event, calendar, clubs) send the logo to Home. */
export const BRAND_HOME_HREF = "/";

type BrandLinkProps = Omit<ComponentProps<typeof GuardedLink>, "href" | "aria-label" | "children"> & {
  /** Use `GuardedLink` for the Home destination. A calendar logo is always a plain link (#1212), still guarded: see the note below. */
  guarded?: boolean;
  /** Where the logo goes. Default is the calendar; only public discovery pages that show the public header use "home" (#1561). */
  destination?: "calendar" | "home";
  /** The accessible name. When the link shows extra text, start it with that text (WCAG 2.5.3). Prefer `labelSuffix`, which adds the product name itself. */
  label?: string;
  /** The accessible name as "<product name> <suffix>", for example "Club portal, calendar", so it follows the stored product name (#2026). */
  labelSuffix?: string;
  /** The product name text beside the symbol: true for the standard stacked wordmark (name over descriptor), or your own text. */
  wordmark?: boolean | ReactNode;
  /** The product name with a section line, in the stored product name (#2026): small name over the section, or name over the small section. */
  section?: { text: string; productFirst?: boolean; className?: string };
};

/**
 * The symbol: the stored logo (#2026) or, with none set or when it cannot be loaded (for example the address is not
 * served from this site), the product's own symbol.
 */
function BrandSymbol({ src, isDefault, className }: { src: string; isDefault: boolean; className?: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const useDefault = isDefault || failedSrc === src;
  return (
    <Image
      alt=""
      aria-hidden="true"
      className={className}
      height={72}
      onError={() => setFailedSrc(src)}
      src={useDefault ? BRAND_SYMBOL_PATH : src}
      unoptimized={!useDefault}
      width={72}
    />
  );
}

/**
 * The one way to draw the IMAdventist symbol (#1496). It is a link to `/calendar` with the accessible name
 * "IMAdventist calendar", a 44px minimum tap target, and the shared focus ring from `a:focus-visible`.
 *
 * Unsaved-changes guard (#1452): every dirty form goes through `useUnsavedChangesGuard`, whose capture-phase
 * document click listener asks before any plain `a[href]` click leaves the page, so this link is guarded on a page
 * with a dirty form whichever link it renders. With `destination="home"`, `guarded` renders `GuardedLink` as well; the
 * calendar logo is always a plain `<a>`, since only a full page load picks up the calendar's own policy (#1212).
 * It stays off by default because `GuardedLink` needs the app router, which a server-rendered page test lacks.
 * In the `/embed/*` iframe pass `target="_top"` so the calendar opens in the top window.
 */
export function BrandLink({ wordmark = false, section, guarded = false, destination = "calendar", label, labelSuffix, className, ...rest }: BrandLinkProps) {
  const branding = useBranding();
  const home = destination === "home";
  const accessibleName = label
    ?? (labelSuffix ? `${branding.productName} ${labelSuffix}` : home ? branding.homeLabel : branding.calendarLabel);
  const symbol = <BrandSymbol className={styles.symbol} isDefault={branding.logo.isDefault} src={branding.logo.src} />;
  const text = section ? (
    <span className={section.className}>
      {section.productFirst
        ? <><strong>{branding.productName}</strong><small>{section.text}</small></>
        : <><small>{branding.productName}</small><strong>{section.text}</strong></>}
    </span>
  ) : wordmark === true ? (
    <span><strong>{branding.productName}</strong>{branding.productDescriptor ? <small>{branding.productDescriptor}</small> : null}</span>
  ) : wordmark || null;
  const classes = [styles.link, className ?? styles.standalone].join(" ");
  const Anchor = guarded ? GuardedLink : NavigationLink;
  // The calendar has its own Content-Security-Policy (it shows map tiles, #1212), which only a full page load picks up.
  if (!home) {
    return (
      <a {...(rest as ComponentProps<"a">)} className={classes} href={BRAND_LINK_HREF} aria-label={accessibleName}>
        {symbol}
        {text}
      </a>
    );
  }
  return (
    <Anchor {...rest} className={classes} href={home ? BRAND_HOME_HREF : BRAND_LINK_HREF} aria-label={accessibleName}>
      {symbol}
      {text}
    </Anchor>
  );
}

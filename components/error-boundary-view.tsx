"use client";

import { ExactValue } from "@/components/exact-value";
import { useEffect } from "react";
import { recordErrorId } from "@/lib/recent-error-ids";
import { sendPageUse } from "@/components/page-use-beacon";
import { CircleAlert, RotateCw } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { ScreenWordsScope } from "@/components/i18n/screen-words";
import { UiWord, useUi } from "@/components/i18n/shared-words";
import { NEUTRAL_ORGANIZATION_NAME, withThe } from "@/modules/system-admin/branding-domain";

type ErrorBoundaryViewProps = {
  error: Error & { digest?: string };
  retry: () => void;
  /**
   * "public" adds the site header, because the boundary replaces the page that would have shown it.
   * "portal" sits inside the account portal's header and is the page's only h1.
   * "workspace" sits inside the staff shell, which already has an h1, so it uses an h2.
   */
  variant: "public" | "portal" | "workspace";
  /**
   * The organization's help address (#2026). This is a client component shown when a page failed to load, so it cannot
   * read the settings itself; without an address it tells the person to contact whoever runs the site, naming no one.
   */
  supportEmail?: string | null;
  /** Who the address belongs to, such as "the Example Conference youth office"; see `supportOfficeName`. */
  supportOffice?: string | null;
};

/**
 * Who the address belongs to: "the {short name} youth office" (club pages) or "the {short name}" (public pages), never
 * doubling "the". The neutral default short name names no one, so it gives "the youth office" or "the support team".
 */
export function supportOfficeName(shortName: string, kind: "youth" | "general") {
  const name = shortName.trim();
  if (!name || name === NEUTRAL_ORGANIZATION_NAME) return kind === "youth" ? "the youth office" : "the support team";
  return kind === "youth" ? `the ${name.replace(/^the\s+/i, "")} youth office` : withThe(name);
}

/** The help sentence. In English it names the office; translated, it points at the address below. */
function ErrorHelp({ supportEmail, supportOffice }: { supportEmail?: string | null; supportOffice?: string | null }) {
  const { w, translated } = useUi();
  if (translated) return w(supportEmail ? "It’s not your fault. Try again, and if it keeps happening, write to the address below." : "It’s not your fault. Try again, and if it keeps happening, tell the people who run this site.");
  return `It\u2019s not your fault. Try again, and if it keeps happening, ${supportEmail ? `email ${supportOffice || "the support team"}` : "tell the people who run this site"}.`;
}

/**
 * Branded error state for a route segment. It never shows the error's message or
 * digest on the page. The error is logged to the console for whoever has the browser open, and only its digest (the
 * server's error id, never the message) is kept in a short browser-side list for the problem report's technical details (#1715).
 */
export function ErrorBoundaryView({ error, retry, variant, supportEmail, supportOffice }: ErrorBoundaryViewProps) {
  useEffect(() => {
    console.error(error);
    recordErrorId(error.digest);
    // A signed-in page that failed to load is counted (no message or id). The public boundary sends nothing.
    if (variant !== "public") sendPageUse({ error: true });
  }, [error, variant]);

  const Heading = variant === "workspace" ? "h2" : "h1";
  const card = (
    <section className="app-error-card" role="alert">
      <span className="app-error-icon"><CircleAlert size={30} aria-hidden="true" /></span>
      <p className="eyebrow"><UiWord text="Something went wrong" /></p>
      <Heading><UiWord text="This page couldn’t load" /></Heading>
      <p><ErrorHelp supportEmail={supportEmail} supportOffice={supportOffice} /></p>
      <div className="app-error-actions">
        <button className="primary-button app-error-action" onClick={() => retry()} type="button">
          <RotateCw size={16} aria-hidden="true" /> <UiWord text="Try again" />
        </button>
        {supportEmail ? <a className="app-error-support" href={`mailto:${supportEmail}`}><UiWord text={supportOffice ? "Email us at" : "Email support at"} /> <ExactValue>{supportEmail}</ExactValue></a> : null}
      </div>
    </section>
  );

  if (variant !== "public") return <ScreenWordsScope>{card}</ScreenWordsScope>;

  return (
    <ScreenWordsScope>
    <main className="public-registration-page public-event-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
        </div>
      </header>
      {card}
    </main>
    </ScreenWordsScope>
  );
}

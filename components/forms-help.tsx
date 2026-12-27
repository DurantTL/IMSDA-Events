"use client";

import { useUi } from "@/components/i18n/shared-words";
import { CircleHelp, X } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import styles from "@/components/forms-help.module.css";
import { ProblemReportSection } from "@/components/problem-report-form";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import { telHref, type FormsHelpContact } from "@/modules/system-admin/forms-help-contact";

/**
 * The small "Help" link (was "Forms help") and popup (#1445): ad-blocker and browser fixes, translation steps in English and Spanish,
 * and the help contact. A quiet text-style button in normal page flow; the popup is a compact dialog on desktop and a
 * short bottom sheet on a phone. Every section starts collapsed (native details), so only headings show until tapped.
 * Dialog behavior (focus trap, Escape, focus back to the button) comes from the shared useAccessibleDialog hook.
 */
export function FormsHelp({ contact, className, labelClassName, label = "Help", mainSiteHref }: {
  contact: FormsHelpContact;
  /** On an event website's own address (#2330), which takes no posts: reports are made from the main site. */
  mainSiteHref?: string;
  /** The button's words. The dialog keeps its "Forms help" title. The shared top bar says "Help". */
  label?: string;
  className?: string;
  /** Wraps the words in a span with this class (and names the button with aria-label), so a phone header can show the icon alone (#1894). */
  labelClassName?: string;
}) {
  // In the page's language on a translated page (#2057); the popup itself stays English.
  const { w, lang } = useUi();
  const text = w(label);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const dialogRef = useAccessibleDialog<HTMLElement>(open, close);

  return (
    <>
      <button
        aria-haspopup="dialog"
        aria-label={labelClassName ? text : undefined}
        className={className ?? `text-button ${styles.trigger}`}
        data-forms-help-trigger=""
        onClick={() => setOpen(true)}
        type="button"
      >
        <CircleHelp aria-hidden="true" size={16} />
        {labelClassName ? <span className={labelClassName}>{text}</span> : text}
      </button>
      {open && createPortal(
        <div
          className={`modal-backdrop ${styles.backdrop}`}
          onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
          role="presentation"
        >
          <section aria-labelledby="forms-help-title" aria-modal="true" className={`modal-card ${styles.card}`} ref={dialogRef} role="dialog" tabIndex={-1} lang={lang()}>
            <div className={styles.head}>
              <h2 id="forms-help-title">Help</h2>
              <button aria-label="Close" className={`icon-button modal-close-button ${styles.close}`} onClick={close} type="button">
                <X aria-hidden="true" size={18} />
              </button>
            </div>
            <FormsHelpSections contact={contact} mainSiteHref={mainSiteHref} />
          </section>
        </div>,
        document.body,
      )}
    </>
  );
}

/** A row in page flow that holds the link, so it is never a bare child of a layout that hides buttons (the phone submit card). */
export function FormsHelpRow({ contact, align = "start" }: { contact: FormsHelpContact; align?: "start" | "end" }) {
  return (
    <div className={align === "end" ? `${styles.row} ${styles.rowEnd}` : styles.row}>
      <FormsHelp contact={contact} />
    </div>
  );
}

/** The four collapsed sections (the last is Report a problem, #1483). Exported so the content can be tested without opening the dialog. */
export function FormsHelpSections({ contact, mainSiteHref }: { contact: FormsHelpContact; mainSiteHref?: string }) {
  return (
    <div className={styles.sections}>
      <details className={styles.section}>
        <summary>Having form issues?</summary>
        <div className={styles.body}>
          <p>If something won&apos;t submit, pause ad blockers, VPNs or privacy extensions for this site, then reload the page.</p>
          <ul>
            <li><strong>Brave:</strong> select the lion icon in the address bar, then turn Shields off for this site.</li>
            <li><strong>Other ad blockers:</strong> select the blocker&apos;s icon next to the address bar, then choose to pause it on this site.</li>
            <li><strong>Avast:</strong> open the Avast shield or extension icon and allow this site.</li>
          </ul>
          <p>Still not working? Clear your browser cache, restart your browser, or restart your device. You can also try a private or incognito window.</p>
          <p>Recommended browsers: Chrome, Edge, Firefox, Safari.</p>
        </div>
      </details>
      <details className={styles.section}>
        <summary>Need translation?<span lang="es"> / ¿Necesita traducción?</span></summary>
        <div className={styles.body}>
          <ul className={styles.steps}>
            <li className={styles.desktopStep}><strong>Chrome or Edge:</strong> right-click the page and choose Translate, or select the translate icon in the address bar.</li>
            <li className={styles.phoneStep}><strong>Safari on iPhone:</strong> tap aA, then Translate.</li>
            <li className={styles.phoneStep}><strong>Chrome on Android:</strong> tap the three dots, then Translate.</li>
          </ul>
          <ul className={styles.steps} lang="es">
            <li className={styles.desktopStep}><strong>Chrome o Edge:</strong> haga clic derecho en la página y elija Traducir, o haga clic en el ícono de traducir en la barra de direcciones.</li>
            <li className={styles.phoneStep}><strong>Safari en iPhone:</strong> toque aA y luego Traducir.</li>
            <li className={styles.phoneStep}><strong>Chrome en Android:</strong> toque los tres puntos y luego Traducir.</li>
          </ul>
        </div>
      </details>
      <details className={styles.section}>
        <summary>Need more help?</summary>
        <div className={styles.body}>
          {contact.email && <p><a href={`mailto:${contact.email}`} translate="no">{contact.email}</a></p>}
          {contact.phone && <p><a href={telHref(contact.phone)} translate="no">{contact.phone}</a></p>}
        </div>
      </details>
      {mainSiteHref ? (
        <details className={styles.section}>
          <summary>Ask, report or suggest</summary>
          <div className={styles.body}>
            <p>Questions, problems and ideas are sent from the main site. <a href={mainSiteHref}>Open the main site</a> and choose Help there.</p>
          </div>
        </details>
      ) : <ProblemReportSection />}
    </div>
  );
}

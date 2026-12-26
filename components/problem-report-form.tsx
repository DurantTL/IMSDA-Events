"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { clearRecentErrorIds, readRecentErrorIds } from "@/lib/recent-error-ids";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { EmailInput, emailBlockingMessage } from "@/components/email-input";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { HoneypotField } from "@/components/honeypot-field";
import { SecurityCheck, securityCheckLoadFailed, type SecurityCheckHandle } from "@/components/security-check/security-check";
import formsHelpStyles from "@/components/forms-help.module.css";
import styles from "@/components/problem-report-form.module.css";
import type { FormsHelpContact } from "@/modules/system-admin/forms-help-contact";
import {
  buildProblemReportDetails,
  SUPPORT_KINDS,
  supportKindText,
  SUPPORT_TEAMS,
  supportTeamText,
  PROBLEM_REPORT_EMAIL_MAX,
  PROBLEM_REPORT_FAILED_TEXT,
  PROBLEM_REPORT_MESSAGE_MAX,
  PROBLEM_REPORT_MESSAGE_MIN,
  PROBLEM_REPORT_MESSAGE_REQUIRED_TEXT,
  type BrowserFacts,
  type ProblemReportDetails,
  type SupportKind,
  type SupportTeam,
} from "@/modules/support/problem-report-domain";

/**
 * "Report a problem" in the Forms help popup (#1483). Sends what happened, an optional email and, when the box is ticked,
 * a short fixed list of technical details. It never reads a form field, cookie or token (see `buildProblemReportDetails`).
 * The popup asks the server for the Security check site key and the signed-in email only when this section is first opened.
 */

const ENDPOINT = "/api/support/problem-reports";

/** The browser facts for the details, read one by one. Nothing else on the page is touched. */
export function readBrowserFacts(): BrowserFacts {
  return {
    href: window.location.pathname,
    userAgent: navigator.userAgent,
    language: navigator.language,
    htmlClassName: document.documentElement.className,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    securityCheckLoadFailed: securityCheckLoadFailed(),
    squareLoadFailed: Boolean(document.querySelector('[data-testid="square-load-failed"]')),
    now: new Date(),
    errorIds: readRecentErrorIds(),
  };
}

type Config = { siteKey: string | null; email: string | null; signedIn?: boolean; contact?: FormsHelpContact };

function ProblemReportForm({ config, emailDefault, idPrefix, onSent }: { config: Config | null; emailDefault: string; idPrefix: string; onSent?: () => void }) {
  const check = useRef<SecurityCheckHandle>(null);
  const [kind, setKind] = useState<SupportKind>("PROBLEM");
  const [team, setTeam] = useState<SupportTeam>("SYSTEM");
  const [message, setMessage] = useState("");
  const [typedEmail, setEmail] = useState("");
  const [emailTouched, setEmailTouched] = useState(false);
  // The signed-in address arrives after the form is drawn; it never replaces something typed.
  const email = emailTouched ? typedEmail : emailDefault;
  const [includeDetails, setIncludeDetails] = useState(true);
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [messageError, setMessageError] = useState("");
  const [emailError, setEmailError] = useState("");
  const [attempted, setAttempted] = useState(false);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  // Which field to focus once its error has rendered; `n` makes a repeat of the same field fire again.
  const [focusRequest, setFocusRequest] = useState<{ field: "message" | "email"; n: number } | null>(null);
  useEffect(() => {
    if (!focusRequest) return;
    (focusRequest.field === "message" ? messageRef.current : document.getElementById(`${idPrefix}-email`))?.focus();
  }, [focusRequest, idPrefix]);
  const focusField = (field: "message" | "email") => setFocusRequest((current) => ({ field, n: (current?.n ?? 0) + 1 }));
  const [reference, setReference] = useState("");
  const [copySent, setCopySent] = useState(false);
  // B6: a typed, unsent report is not lost by leaving the page. The email is prefilled, so only the description counts.
  useUnsavedChangesGuard(message.trim() !== "" && reference === "", "You have typed a message that has not been sent. Leave this page and discard it?");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The popup is a portal: a React submit bubbles to any form the popup's link sits inside (the registration form).
    event.stopPropagation();
    if (busy) return;
    setAttempted(true);
    setError("");
    setMessageError("");
    setEmailError("");
    if (message.trim().length < PROBLEM_REPORT_MESSAGE_MIN) {
      setMessageError(kind === "PROBLEM" ? PROBLEM_REPORT_MESSAGE_REQUIRED_TEXT : "Write a few words first.");
      focusField("message");
      return;
    }
    if (email.trim() && emailBlockingMessage("Email", email)) {
      focusField("email");
      return;
    }
    if (!check.current?.require(supportKindText[kind].send)) return;
    setBusy(true);
    let details: ProblemReportDetails | null = null;
    if (includeDetails && kind === "PROBLEM") {
      try {
        details = buildProblemReportDetails(readBrowserFacts());
      } catch {
        details = null;
      }
    }
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...check.current?.headers() },
        body: JSON.stringify({ kind, team, message, email, details, website }),
      });
      const body = await response.json().catch(() => ({})) as { reference?: string; message?: string; field?: string; copy?: string };
      check.current?.settle(body);
      if (!response.ok) {
        if (check.current?.isRejection(body)) return;
        const text = body.message ?? PROBLEM_REPORT_FAILED_TEXT;
        // A field problem lands next to its field.
        if (body.field === "message") { setMessageError(text); focusField("message"); }
        else if (body.field === "email") { setEmailError(text); focusField("email"); }
        else setError(text);
        return;
      }
      if (details) clearRecentErrorIds();
      setReference(body.reference ?? "");
      setCopySent(body.copy === "sent");
      setMessage("");
      onSent?.();
    } catch {
      check.current?.settle();
      setError(PROBLEM_REPORT_FAILED_TEXT);
    } finally {
      setBusy(false);
    }
  }

  if (reference) {
    return (

          <p className={styles.thanks} role="status">
            Thanks — reference <span className={styles.reference} translate="no">{reference}</span>. Our team has it.
            {" "}<button className="text-button" onClick={() => setReference("")} type="button">Send another</button>
            {copySent ? " We emailed a copy to the email you gave. If we need more, we will write there." : email ? " If we need more, we will write to the email you gave." : ""}
          </p>
    );
  }

  return (
          <form className={styles.form} noValidate onSubmit={submit}>
            <fieldset className={styles.kinds}>
              <legend>What is it?</legend>
              {SUPPORT_KINDS.map((value) => (
                <label className={styles.checkRow} key={value}>
                  <input checked={kind === value} name="kind" onChange={() => setKind(value)} type="radio" value={value} />
                  <span className={styles.checkText}>{supportKindText[value].choice}</span>
                </label>
              ))}
            </fieldset>
            <div className={styles.label}>
              <label htmlFor={`${idPrefix}-team`}>Who is it for?</label>
              <select aria-describedby={team === "YOUTH" ? `${idPrefix}-team-note` : undefined} id={`${idPrefix}-team`} name="team" onChange={(event) => setTeam(event.target.value as SupportTeam)} value={team}>
                {SUPPORT_TEAMS.map((value) => <option key={value} value={value}>{supportTeamText[value].choice}</option>)}
              </select>
              {team === "YOUTH" && <span id={`${idPrefix}-team-note`}>If you are under 18, an adult such as a parent or your club director gets a copy of the reply.</span>}
            </div>
            <div className={styles.label}>
              <label htmlFor={`${idPrefix}-message`}>{supportKindText[kind].prompt}</label>
              <textarea
                {...fieldErrorProps(`${idPrefix}-message-error`, messageError, `${idPrefix}-count`)}
                id={`${idPrefix}-message`}
                maxLength={PROBLEM_REPORT_MESSAGE_MAX}
                name="message"
                onChange={(event) => { setMessage(event.target.value); setMessageError(""); }}
                ref={messageRef}
                required
                value={message}
              />
              <FieldError id={`${idPrefix}-message-error`}>{messageError}</FieldError>
              <span className={`${styles.hint} ${styles.count}`} id={`${idPrefix}-count`}>{message.length} of {PROBLEM_REPORT_MESSAGE_MAX}</span>
            </div>
            <div className={styles.label}>
              <label htmlFor={`${idPrefix}-email`}>Email (optional, so we can follow up)</label>
              <EmailInput
                error={emailError}
                id={`${idPrefix}-email`}
                label="Email"
                maxLength={PROBLEM_REPORT_EMAIL_MAX}
                name="email"
                onValueChange={(value) => { setEmailTouched(true); setEmail(value); setEmailError(""); }}
                showNow={attempted}
                value={email}
              />
            </div>
            {kind === "PROBLEM" && (
            <label className={styles.checkRow}>
              <input checked={includeDetails} name="includeDetails" onChange={(event) => setIncludeDetails(event.target.checked)} type="checkbox" />
              <span className={styles.checkText}>
                Include technical details
                <span className={styles.hint}>The page address (nothing after the ?), the time, your browser, language and window size, and the ids of any recent page errors (no messages). Never what you typed into a form.</span>
              </span>
            </label>
            )}
            <HoneypotField onChange={setWebsite} value={website} />
            <SecurityCheck action="problem-report" config={config?.siteKey ? { siteKey: config.siteKey, contact: config.contact } : null} handleRef={check} />
            {error && <p className={`form-error ${styles.error}`} role="alert">{error}</p>}
            <button className={`primary-button ${styles.send}`} disabled={busy} type="submit">{busy ? "Sending…" : supportKindText[kind].send}</button>
          </form>
  );
}

/** The server facts the form needs, fetched once, the first time it is wanted. */
function useProblemReportConfig() {
  const [config, setConfig] = useState<Config | null>(null);
  const started = useRef(false);
  const load = useCallback(async () => {
    if (started.current) return;
    started.current = true;
    try {
      const response = await fetch(ENDPOINT, { cache: "no-store" });
      const body = await response.json() as Partial<Config>;
      setConfig({ siteKey: body.siteKey ?? null, email: body.email ?? null, signedIn: body.signedIn, contact: body.contact ?? undefined });
    } catch {
      // The form still works: without a site key the server decides (a blocked check never leaves anyone stuck).
      setConfig({ siteKey: null, email: null });
    }
  }, []);
  return { config, load };
}

/** The form on the /support page. After a send it refreshes the page so the new request is listed. */
export function SupportRequestForm() {
  const router = useRouter();
  const { config, load } = useProblemReportConfig();
  useEffect(() => { void load(); }, [load]);
  return <ProblemReportForm config={config} emailDefault={config?.email ?? ""} idPrefix="support-request" onSent={() => router.refresh()} />;
}

export function ProblemReportSection() {
  const { config, load } = useProblemReportConfig();
  return (
    <details className={formsHelpStyles.section} onToggle={(event) => { if (event.currentTarget.open) void load(); }}>
      <summary>Ask, report or suggest</summary>
      <div className={formsHelpStyles.body}>
        <ProblemReportForm config={config} emailDefault={config?.email ?? ""} idPrefix="problem-report" />
        {config?.signedIn && <p><a href="/support">See what you have sent and our replies</a></p>}
      </div>
    </details>
  );
}

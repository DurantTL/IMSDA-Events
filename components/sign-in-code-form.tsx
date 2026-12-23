"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "@/components/i18n/page-language";
import { OneTimeCodeInput } from "@/components/one-time-code-input";
import styles from "@/components/sign-in-code-form.module.css";

/**
 * Step 2 of 2 for a club role without two-step sign-in (#1410): the six-digit code emailed after the password.
 * "Tired of codes?" continues to two-step setup, but only after the code is accepted: setup is not reachable before.
 */
export function SignInCodeForm({
  next,
  setupPath,
  codeAlreadySent,
}: {
  /** Where to go once the code is accepted (already validated by the page). */
  next: string;
  /** The two-step page, carrying the same way back. */
  setupPath: string;
  codeAlreadySent: boolean;
}) {
  const router = useRouter();
  const { t, serverText } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState(codeAlreadySent ? "" : t("code.noneSent"));

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const wantsSetup = submitter?.dataset.intent === "setup";
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/attendee/sign-in-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: String(form.get("code") ?? "") }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message ?? t("code.checkFailed"));
      router.replace(wantsSetup ? setupPath : next);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("code.checkFailed"));
      setBusy(false);
    }
  }

  async function resend() {
    setSending(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch("/api/attendee/sign-in-code/send", { method: "POST" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message ?? t("code.sendFailed"));
      setStatus(result.message ?? t("code.sent.new"));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("code.sendFailed"));
    } finally {
      setSending(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      <div className={styles.field}>
        <OneTimeCodeInput label={t("code.label")} autoFocus disabled={busy} />
      </div>
      {error && <p className="form-error" role="alert">{serverText(error)}</p>}
      {status && <p className={styles.status} role="status">{serverText(status)}</p>}
      <button className="primary-button full-button" type="submit" disabled={busy}>
        {busy ? t("common.signingIn") : t("common.signIn")}
      </button>
      <div className={styles.links}>
        <button className={styles.linkButton} type="button" onClick={resend} disabled={sending || busy}>
          {sending ? t("common.sending") : t("code.sendNew")}
        </button>
      </div>
      <div className={styles.notice}>
        <p><strong>{t("code.tired")}</strong> {t("code.tiredHelp")}</p>
        <button className={styles.linkButton} type="submit" data-intent="setup" disabled={busy}>
          {t("code.setUp")}
        </button>
      </div>
    </form>
  );
}

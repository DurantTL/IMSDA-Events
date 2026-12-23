"use client";

import { ExactValue } from "@/components/exact-value";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { EnglishContent, useTranslation } from "@/components/i18n/page-language";
import { Eye, EyeOff, KeyRound, MailCheck } from "lucide-react";
import { SecurityCheck, type SecurityCheckConfig, type SecurityCheckHandle } from "@/components/security-check/security-check";
import { OneTimeCodeInput } from "@/components/one-time-code-input";

/**
 * Resetting an attendee password: the address, then the code and the new
 * password together.
 *
 * A code rather than a link, for the reason ADR 0003 gives — a link works for
 * whoever opens it — and with a practical benefit here too. Someone who asks on
 * a laptop and reads mail on a phone can type six digits back into the laptop;
 * a link opened on the phone would have signed them in on the wrong device.
 *
 * The waiting copy has to be true whether or not the address has an account,
 * whether or not it has a password, and whether or not it uses Google, because
 * the server tells this component none of those things.
 */
export function AttendeePasswordResetForm({ securityCheck = null }: { securityCheck?: SecurityCheckConfig }) {
  const check = useRef<SecurityCheckHandle>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const { language, t, serverText } = useTranslation();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  /** Only ever set by a development server with no account email configured. */
  const [developmentCode, setDevelopmentCode] = useState<string | null>(null);

  async function requestCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check.current?.require(t("reset.sendCode"))) return;
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "");
    try {
      const response = await fetch("/api/attendee/password-reset/request", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...check.current?.headers() },
        body: JSON.stringify({ email }),
      });
      const result = await response.json();
      check.current?.settle(result);
      if (!response.ok && check.current?.isRejection(result)) {
        setBusy(false);
        return;
      }
      if (!response.ok) throw new Error(result.message ?? t("reset.sendFailed"));
      setDevelopmentCode(result.developmentCode ?? null);
      setSentTo(email);
      setBusy(false);
    } catch (caught) {
      check.current?.settle();
      setError(caught instanceof Error ? caught.message : t("reset.sendFailed"));
      setBusy(false);
    }
  }

  async function completeReset(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/attendee/password-reset/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: form.get("code"), password: form.get("password") }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? t("signIn.codeFailed"));
      router.replace("/account");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("signIn.codeFailed"));
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <form className="auth-form" onSubmit={completeReset}>
        <div className="auth-success">
          <strong>{t("common.check")} <ExactValue>{sentTo}</ExactValue></strong>
          <p>{t("reset.codeSent")}</p>
        </div>
        {developmentCode && (
          <div className="local-credentials">
            <strong>{t("common.developmentCode")}</strong>
            <span>{developmentCode}</span>
            <small>{t("common.developmentCodeNote")}</small>
          </div>
        )}
        {/* Not auto-submitting: the new password is still to come, and posting
          * an empty one would spend the code on a request that cannot succeed. */}
        <OneTimeCodeInput label={t("common.sixDigitCode")} autoFocus disabled={busy} autoSubmit={false} />
        <label>
          {t("reset.newPassword")}
          <span className="password-field">
            <input
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              maxLength={128}
            />
            <button
              type="button"
              aria-label={showPassword ? t("common.hidePassword") : t("common.showPassword")}
              onClick={() => setShowPassword((value) => !value)}
            >
              {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </span>
        </label>
        <p className="field-help">{t("reset.signsOut")}</p>
        {error && <p className="form-error" role="alert">{serverText(error)}</p>}
        <button className="primary-button full-button" type="submit" disabled={busy}>
          <KeyRound aria-hidden="true" size={17} /> {busy ? t("reset.saving") : t("reset.setPassword")}
        </button>
        <button
          className="auth-back-link"
          type="button"
          onClick={() => { setSentTo(null); setDevelopmentCode(null); setError(""); }}
        >
          {t("common.useDifferentAddress")}
        </button>
      </form>
    );
  }

  return (
    <form className="auth-form" onSubmit={requestCode}>
      <label>
        {t("common.email")}
        <input name="email" type="email" autoComplete="username" required maxLength={254} ref={emailRef} />
      </label>
      <EnglishContent language={language}><SecurityCheck config={securityCheck} action="forgot-password" handleRef={check} emailCode={{ getEmail: () => emailRef.current?.value ?? "" }} /></EnglishContent>
      {error && <p className="form-error" role="alert">{serverText(error)}</p>}
      <button className="primary-button full-button" type="submit" disabled={busy}>
        <MailCheck aria-hidden="true" size={17} /> {busy ? t("common.sending") : t("reset.sendCode")}
      </button>
      <p className="field-help">
        {t("reset.remembered")} <Link href="/account/sign-in">{t("common.signIn")}</Link>.
      </p>
    </form>
  );
}

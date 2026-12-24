"use client";

import { EmailInput, emailBlockingMessage } from "@/components/email-input";
import { ExactValue } from "@/components/exact-value";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EnglishContent, useTranslation } from "@/components/i18n/page-language";
import { passwordLabelsFor } from "@/components/i18n/password-labels";
import { SITE_MAYBE_UPDATING_MESSAGE, SITE_UPDATING_MESSAGE } from "@/lib/submit-json";
import { useEffect, useRef, useState } from "react";
import { SecurityCheck, type SecurityCheckConfig, type SecurityCheckHandle } from "@/components/security-check/security-check";
import { SubmitRetryNotice } from "@/components/submit-retry-notice";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import { Eye, EyeOff, LogIn, MailCheck, UserPlus } from "lucide-react";
import { OneTimeCodeInput } from "@/components/one-time-code-input";
import {
  allPasswordRequirementsMet,
  PasswordRequirementsChecklist,
} from "@/components/password-requirements-checklist";
import {
  attendeeAuthReturnPathFromHash,
  attendeeSignUpEmailPrefill,
  removeAttendeeAuthFragment,
  takeAttendeeAuthReturnPath,
} from "@/modules/attendee-accounts/sign-up-prefill";

/**
 * Creating an attendee account: details, then the code that arrives by email.
 *
 * The second step is a code rather than a link on purpose. A link in an inbox is
 * spendable by whoever opens it — including the address's real owner clicking to
 * see what an unexpected email was, which would verify somebody else's sign-up
 * onto their registrations. A code has to be typed back into this page.
 *
 * That also shapes what this component says while waiting. It cannot tell the
 * person whether the address already had an account, because the server does not
 * tell it either, so the waiting copy has to be true in both cases.
 */
export function AttendeeSignUpForm({
  initialEmail = "",
  invited = false,
  securityCheck = null,
  youth = false,
}: {
  initialEmail?: string;
  /** Arrived from a club or Area Coordinator invite: the email help speaks to that. */
  invited?: boolean;
  securityCheck?: SecurityCheckConfig;
  /** A youth under 18 with a club code: also asks for the code and a parent's email. */
  youth?: boolean;
}) {
  const check = useRef<SecurityCheckHandle>(null);
  const router = useRouter();
  const { language, t, serverText } = useTranslation();
  const passwordLabels = passwordLabelsFor(language);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState(initialEmail);
  const [parentAddress, setParentAddress] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [siteUpdating, setSiteUpdating] = useState<string | false>(false);
  /** Only ever set by a development server with no account email configured. */
  const [developmentCode, setDevelopmentCode] = useState<string | null>(null);

  useEffect(() => {
    if (!window.location.hash) return;
    attendeeAuthReturnPathFromHash(window.location.hash);
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const prefill = attendeeSignUpEmailPrefill(fragment.get("email") ?? undefined);
    if (!initialEmail && prefill) {
      // The address arrives in the URL fragment, which only the browser can read.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEmail(prefill);
    }
    removeAttendeeAuthFragment();
  }, [initialEmail]);

  // Kept in memory only, so Try again after a restart sends what was typed (#1263). Never stored.
  const pendingRef = useRef<{ kind: "details" | "code"; body: Record<string, unknown> } | null>(null);

  async function send(kind: "details" | "code", body: Record<string, unknown>) {
    if (busy) return;
    // Only the details step carries the check; the emailed code step is already tied to this browser.
    if (kind === "details" && !check.current?.require(t("signUp.create"))) return;
    pendingRef.current = { kind, body };
    setSiteUpdating(false);
    setBusy(true);
    setError("");
    const email = String(body.email ?? "");
    try {
      const response = await submitJson(
        kind === "details" ? (youth ? "/api/attendee/youth/sign-up" : "/api/attendee/sign-up") : "/api/attendee/verify-email",
        body,
        kind === "details" ? { init: { headers: check.current?.headers() } } : undefined,
      );
      if (response.unavailable) {
        if (kind === "details") check.current?.settle();
        const unavailable = unavailableMessage(response);
        setSiteUpdating(unavailable === SITE_UPDATING_MESSAGE ? t("common.siteUpdating") : unavailable === SITE_MAYBE_UPDATING_MESSAGE ? t("common.siteMaybeUpdating") : unavailable);
        setBusy(false);
        return;
      }
      pendingRef.current = null;
      const result = response.body as { message?: string; developmentCode?: string };
      if (kind === "details") {
        check.current?.settle(result);
        if (!response.ok && check.current?.isRejection(result)) {
          setBusy(false);
          return;
        }
      }
      if (kind === "code") {
        if (!response.ok) throw new Error(result.message ?? t("signIn.codeFailed"));
        router.replace(takeAttendeeAuthReturnPath() ?? "/account");
        router.refresh();
        return;
      }
      if (!response.ok) throw new Error(result.message ?? t("signUp.failed"));
      setDevelopmentCode(result.developmentCode ?? null);
      setSentTo(email);
      setBusy(false);
    } catch (caught) {
      if (kind === "details") check.current?.settle();
      setError(caught instanceof Error ? caught.message : kind === "code" ? t("signIn.codeFailed") : t("signUp.failed"));
      setBusy(false);
    }
  }

  function submitDetails(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAttempted(true);
    // The form is noValidate so the browser's own bubble never competes with the shared email message.
    const form = new FormData(event.currentTarget);
    if (!String(form.get("displayName") ?? "").trim() || !email.trim() || !password) {
      setError(t("signUp.missingFields"));
      return;
    }
    if (emailBlockingMessage(t("common.email"), email)) return;
    if (youth && emailBlockingMessage("Parent or guardian email", parentAddress)) return;
    const extra = youth ? { code: String(form.get("code") ?? "").trim(), parentEmail: String(form.get("parentEmail") ?? "").trim() } : {};
    if (youth && (!extra.code || !extra.parentEmail)) {
      setError("Enter your club code and your parent's email address.");
      return;
    }
    void send("details", { email, displayName: form.get("displayName"), password: form.get("password"), ...extra });
  }

  function submitCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void send("code", { code: form.get("code") });
  }

  const retryNotice = siteUpdating
    ? <SubmitRetryNotice retryLabel={t("common.tryAgain")} retryingLabel={t("common.tryingAgain")} message={siteUpdating} busy={busy} onRetry={() => { const pending = pendingRef.current; if (pending) void send(pending.kind, pending.body); }} />
    : null;

  if (sentTo) {
    return (
      <form className="auth-form" onSubmit={submitCode}>
        <div className="auth-success">
          <strong>{t("common.check")} <ExactValue>{sentTo}</ExactValue></strong>
          <p>{t("signUp.codeSent")}</p>
        </div>
        {developmentCode && (
          <div className="local-credentials">
            <strong>{t("common.developmentCode")}</strong>
            <span>{developmentCode}</span>
            <small>{t("common.developmentCodeNote")}</small>
          </div>
        )}
        <OneTimeCodeInput label={t("common.sixDigitCode")} autoFocus disabled={busy} />
        {retryNotice}
        {error && <p className="form-error" role="alert">{serverText(error)}</p>}
        <button className="primary-button full-button" type="submit" disabled={busy}>
          <MailCheck aria-hidden="true" size={17} /> {busy ? t("common.checking") : t("signUp.verifyContinue")}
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
    <form className="auth-form" noValidate onSubmit={submitDetails}>
      {youth && (
        <label>
          Club code
          <input name="code" type="text" autoCapitalize="characters" autoComplete="off" spellCheck={false} required maxLength={40} />
        </label>
      )}
      <label>
        {t("signUp.name")}
        <input
          name="displayName"
          type="text"
          autoComplete="name"
          required
          maxLength={120}
          onChange={(event) => setDisplayName(event.target.value)}
        />
      </label>
      <label>
        {t("common.email")}
        <EmailInput
          invalidMessage={t("common.invalidEmail")}
          autoComplete="username"
          label={t("common.email")}
          maxLength={254}
          name="email"
          onValueChange={setEmail}
          required
          showNow={attempted}
          value={email}
        />
      </label>
      <p className="field-help">
        {youth
          ? "Use your own email address. You will sign in with it."
          : invited
          ? t("signUp.helpInvited")
          : t("signUp.help")}
      </p>
      <label>
        {t("common.password")}
        <span className="password-field">
          <input
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            required
            maxLength={128}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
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
      <PasswordRequirementsChecklist password={password} owner={{ email, displayName }} ariaLabel={t("common.password.requirements")} labels={passwordLabels} />
      {youth && (
        <>
          <label>
            Parent or guardian email
            <EmailInput autoComplete="off" label="Parent or guardian email" maxLength={254} name="parentEmail" onValueChange={setParentAddress} required showNow={attempted} value={parentAddress} />
          </label>
          <p className="field-help">We email them a link. Your account works only after they approve it.</p>
        </>
      )}
      {retryNotice}
      <EnglishContent language={language}><SecurityCheck config={securityCheck} action="attendee-sign-up" handleRef={check} emailCode={{ getEmail: () => email }} /></EnglishContent>
      {error && <p className="form-error" role="alert">{serverText(error)}</p>}
      <button
        className="primary-button full-button"
        type="submit"
        disabled={busy || !allPasswordRequirementsMet(password, { email, displayName })}
      >
        <UserPlus aria-hidden="true" size={17} /> {busy ? t("signUp.creating") : t("signUp.create")}
      </button>
      <div className="auth-alternate">
        <strong>{t("signUp.haveAccount")}</strong>
        <Link className="secondary-button full-button" href="/account/sign-in">
          <LogIn aria-hidden="true" size={17} /> {t("signUp.signInInstead")}
        </Link>
      </div>
    </form>
  );
}

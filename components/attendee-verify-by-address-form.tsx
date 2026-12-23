"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useTranslation } from "@/components/i18n/page-language";
import { OneTimeCodeInput } from "@/components/one-time-code-input";

/** Verify an address with the code an administrator's "Send verification email" mailed. */
export function AttendeeVerifyByAddressForm() {
  const router = useRouter();
  const { t, serverText } = useTranslation();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/attendee/verify-email/by-address", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.get("email"), code: form.get("code") }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? t("verify.failed"));
      router.replace("/account");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("verify.failed"));
      setBusy(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <label>
        {t("common.email")}
        <input name="email" type="email" autoComplete="username" required maxLength={254} />
      </label>
      <OneTimeCodeInput label={t("verify.codeLabel")} />
      {error && <p className="form-error" role="alert">{serverText(error)}</p>}
      <button className="primary-button full-button" type="submit" disabled={busy}>
        <ShieldCheck aria-hidden="true" size={17} /> {busy ? t("common.checking") : t("verify.button")}
      </button>
    </form>
  );
}

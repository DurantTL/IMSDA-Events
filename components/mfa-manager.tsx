"use client";

import Link from "next/link";
import { useState } from "react";
import { KeyRound, ShieldCheck, ShieldAlert } from "lucide-react";
import { startAuthentication } from "@simplewebauthn/browser";
import { OneTimeCodeInput } from "@/components/one-time-code-input";
import { passkeyPromptMessage, postPasskeyJson } from "@/components/passkey-unlock-button";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";

export type MfaStatus = {
  required: boolean;
  status: "NONE" | "PENDING" | "ACTIVE";
  confirmedAt: string | null;
  lastVerifiedAt: string | null;
  unusedRecoveryCodes: number;
};

/**
 * Managing two-step sign-in (authenticator app) from account settings.
 *
 * An account whose role requires two-step sign-in is enrolled during sign-in instead — it
 * never reaches a session without one — so what this panel adds is enrolling
 * *before* that role is granted, and replacing recovery codes after using them.
 */
export function MfaManager({
  initialStatus,
  endpoint = "/api/auth/mfa",
  attendee = false,
  otherMethodAvailable = false,
  onEnrolled,
  heading = "Two-step sign-in",
  eyebrow = "Account security",
  hideIntro = false,
  hasPasskey = false,
}: {
  initialStatus: MfaStatus;
  endpoint?: string;
  attendee?: boolean;
  /** Whether a passkey already covers this account's second-step requirement. */
  otherMethodAvailable?: boolean;
  /** Called once an authenticator is confirmed and turned on. */
  onEnrolled?: () => void;
  /** The setup screen names the method, not the feature (#1410). */
  heading?: string;
  eyebrow?: string;
  /** The setup screen already said why; skip the generic paragraph. */
  hideIntro?: boolean;
  /** Staff: the account has a passkey, so setup is confirmed with it instead of the password. */
  hasPasskey?: boolean;
}) {
  const [status, setStatus] = useState(initialStatus);
  const [offer, setOffer] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Set when the server wants a current code before issuing new recovery
  // codes (attendee accounts whose session hasn't passed a second step lately).
  const [needsCodeToRegenerate, setNeedsCodeToRegenerate] = useState(false);

  async function call(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) {
        if (result.error === "RECENT_VERIFICATION_REQUIRED") setNeedsCodeToRegenerate(true);
        // The shared refusal also names passkeys and passwords; this form only takes a code.
        if (result.error === "RECENT_VERIFICATION_REQUIRED" && !attendee) {
          throw new Error(status.status === "ACTIVE"
            ? "Enter a code from your authenticator, or one of your recovery codes."
            : hasPasskey
              ? "That passkey couldn't be confirmed. Try again."
              : "That didn't match. Check your current password and try again.");
        }
        throw new Error(result.message ?? "That could not be completed.");
      }
      return result;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be completed.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  // Staff confirm it is them before setup starts: the current password, or a passkey when one exists.
  const [askingForProof, setAskingForProof] = useState(false);

  async function begin(proof?: Record<string, unknown>) {
    const result = await call(proof ? { action: "begin", proof } : { action: "begin" });
    if (result) {
      setAskingForProof(false);
      setRecoveryCodes(null);
      setOffer(result);
    }
  }

  async function beginWithProof(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = new FormData(event.currentTarget).get("password");
    await begin({ password: typeof password === "string" ? password : "" });
  }

  async function beginWithPasskey() {
    setError("");
    setBusy(true);
    try {
      const { options } = await postPasskeyJson("/api/auth/passkeys/verification/options");
      const response = await startAuthentication({ optionsJSON: options as Parameters<typeof startAuthentication>[0]["optionsJSON"] });
      await begin({ passkey: response });
    } catch (caught) {
      setError(passkeyPromptMessage(caught, "That passkey couldn't be checked."));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const result = await call({ action: "confirm", code: form.get("code") });
    if (result) {
      setOffer(null);
      setStatus(result.status);
      // The finish step waits for "I've saved these" below: the codes are shown only once.
      setRecoveryCodes(result.recoveryCodes);
    }
  }

  async function regenerate(code?: string) {
    // Staff always prove it is them first (as when changing a passkey); an attendee is asked only when the server wants it.
    const result = await call(code
      ? { action: "regenerate-recovery-codes", ...(attendee ? { code } : { proof: { code } }) }
      : { action: "regenerate-recovery-codes" });
    if (result) {
      setNeedsCodeToRegenerate(false);
      setRecoveryCodes(result.recoveryCodes);
      setStatus({ ...status, unusedRecoveryCodes: result.recoveryCodes.length });
    }
  }

  return (
    <section className="panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h2>{heading}</h2>
        </div>
        <span className="count-badge">
          {status.status === "ACTIVE"
            ? <><ShieldCheck aria-hidden="true" size={16} /> On</>
            : <><ShieldAlert aria-hidden="true" size={16} /> Off</>}
        </span>
      </div>

      {status.status === "ACTIVE" ? (
        <p className="quiet-copy">
          An authenticator is protecting this account
          {status.confirmedAt ? ` since ${formatInConferenceTime(status.confirmedAt, { month: "numeric", day: "numeric", year: "numeric" })}` : ""}.
          {" "}{status.unusedRecoveryCodes} recovery code{status.unusedRecoveryCodes === 1 ? "" : "s"} remain unused.
        </p>
      ) : !offer && !hideIntro && (
        // Only before setup starts: once the key is on screen its own help text takes over (#568).
        <p className="quiet-copy">
          {status.required
            ? "Your role requires two-step sign-in. You will be asked to set it up the next time you sign in."
            : attendee
              ? otherMethodAvailable
                ? "A passkey is already set up for this account, so an authenticator is optional. Add one too if you'd like a backup."
                : "Add an authenticator app, or set up a passkey instead — either one satisfies the requirement before this account may reach medical information or club rosters."
              : "Turn on two-step sign-in so a leaked password is not enough to sign in as you. Accounts with an administrative or event role are required to use it."}
        </p>
      )}

      {recoveryCodes && (
        <div className="auth-success">
          <strong>Save your recovery codes</strong>
          <p>Each signs you in once if you lose your authenticator. They are shown only now.</p>
          <ul className="recovery-code-list">
            {recoveryCodes.map((code) => <li key={code}><code>{code}</code></li>)}
          </ul>
          {onEnrolled && (
            <button className="primary-button" type="button" onClick={onEnrolled}>
              I&apos;ve saved these codes
            </button>
          )}
        </div>
      )}

      {offer && (
        <form className="form-stack" onSubmit={confirm}>
          <p className="field-help">
            Add this key to an authenticator app, then enter the code it shows. Nothing changes
            until a code is confirmed.
          </p>
          {/* Wraps, so the whole key shows on a phone. */}
          <textarea
            aria-label="Setup key"
            className="copy-field"
            readOnly
            rows={2}
            value={offer.secret}
            onFocus={(event) => event.currentTarget.select()}
          />
          <OneTimeCodeInput label="Code from your authenticator" />
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="form-actions">
            <button className="secondary-button" type="button" onClick={() => setOffer(null)}>Cancel</button>
            <button className="primary-button" type="submit" disabled={busy}>
              <ShieldCheck size={16} /> {busy ? "Confirming…" : "Confirm and turn on"}
            </button>
          </div>
        </form>
      )}

      {!offer && status.status !== "ACTIVE" && (
        <>
          {attendee && (
            <p className="field-help">
              Works with Google Authenticator, Microsoft Authenticator, Apple Passwords, 1Password, and
              similar apps. <Link href="/account/help/authenticator">Which app should I use?</Link>
            </p>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          {!attendee && askingForProof && !hasPasskey && (
            <form className="form-stack" onSubmit={beginWithProof}>
              <label>
                Current password
                <input name="password" type="password" autoComplete="current-password" required maxLength={128} />
              </label>
              <div className="form-actions">
                <button className="secondary-button" type="button" disabled={busy} onClick={() => { setAskingForProof(false); setError(""); }}>Cancel</button>
                <button className="primary-button" type="submit" disabled={busy}>
                  <ShieldCheck size={16} /> {busy ? "Checking…" : "Continue"}
                </button>
              </div>
            </form>
          )}
          {(attendee || !askingForProof || hasPasskey) && (
            <button
              className="primary-button"
              type="button"
              disabled={busy}
              onClick={() => {
                if (attendee) void begin();
                else if (hasPasskey) void beginWithPasskey();
                else setAskingForProof(true);
              }}
            >
              <ShieldCheck size={16} /> {busy ? "Preparing…" : hasPasskey && !attendee ? "Set up an authenticator with your passkey" : "Set up an authenticator"}
            </button>
          )}
        </>
      )}

      {!offer && status.status === "ACTIVE" && (
        <>
          {needsCodeToRegenerate || !attendee ? (
            <form
              className="form-stack"
              onSubmit={(event) => {
                event.preventDefault();
                const code = new FormData(event.currentTarget).get("code");
                void regenerate(typeof code === "string" ? code : undefined);
              }}
            >
              <OneTimeCodeInput label={attendee ? "Code from your authenticator" : "Code from your authenticator, or a recovery code"} />
              {error && <p className="form-error" role="alert">{error}</p>}
              <button className="secondary-button" type="submit" disabled={busy}>
                <KeyRound size={16} /> Issue new recovery codes
              </button>
            </form>
          ) : (
            <>
              {error && <p className="form-error" role="alert">{error}</p>}
              <button className="secondary-button" type="button" disabled={busy} onClick={() => void regenerate()}>
                <KeyRound size={16} /> Issue new recovery codes
              </button>
            </>
          )}
          <p className="field-help">
            Two-step sign-in stays on. If you lose your device, use a recovery code, or {attendee ? "use the recovery link below" : "ask a system administrator to reset it"}.
          </p>
        </>
      )}
    </section>
  );
}

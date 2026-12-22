"use client";

import { useState } from "react";
import { WalletCards } from "lucide-react";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import type { WalletProvider, WalletSettingsView } from "@/modules/wallet/settings";
import styles from "./wallet-settings-panel.module.css";

const ENDPOINT = "/api/admin/platform-settings/wallet";
const day = (iso: string) => formatInConferenceTime(iso, { month: "long", day: "numeric", year: "numeric" });

async function fileBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "application/pkcs10" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * The Apple and Google Wallet accounts (#267) on Platform settings. Only a system administrator reaches the page and the
 * route checks again. Keys go to the server once and never come back.
 */
export function WalletSettingsPanel({ initial }: { initial: WalletSettingsView }) {
  const [settings, setSettings] = useState(initial);
  const [issuerId, setIssuerId] = useState(initial.google.issuerId ?? "");
  const [keyChosen, setKeyChosen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { confirm, confirmDialog } = useConfirm();
  const { apple, google } = settings;
  useUnsavedChangesGuard(keyChosen || issuerId.trim() !== (google.issuerId ?? ""), "The Google Wallet account has not been saved. Leave and discard it?");

  async function send(body: unknown, done: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson(ENDPOINT, body, { method: "POST", init: { cache: "no-store" } });
      const data = response.body as { settings?: WalletSettingsView; requestPem?: string; message?: string } | null;
      if (!response.ok || !data?.settings) {
        setError(data?.message ?? "That could not be saved. Try again.");
        return null;
      }
      setSettings(data.settings);
      setNotice(done);
      return data;
    } catch {
      setError("That could not be saved. Try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function makeRequest() {
    if (apple.requestPending && !(await confirm({
      title: "Make a new request file",
      confirmLabel: "Make a new file",
      body: <p>A certificate made from the earlier file will no longer be accepted here.</p>,
    }))) return;
    const data = await send({ action: "apple-request" }, "Request file downloaded. Give it to Apple, then upload the certificate here.");
    if (data?.requestPem) download("wallet-pass.certSigningRequest", data.requestPem);
  }

  async function uploadCertificate(file: File) {
    await send({ action: "apple-certificate", certificateBase64: await fileBase64(file) }, "Saved. Apple Wallet is ready.");
  }

  async function saveGoogle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = (form.elements.namedItem("wallet-google-key") as HTMLInputElement).files?.[0];
    if (!file) return;
    const data = await send({ action: "google", issuerId, serviceAccountJson: await file.text() }, "Saved. Save a test pass to check it with Google.");
    if (data) {
      form.reset();
      setKeyChosen(false);
    }
  }

  async function remove(provider: WalletProvider, name: string) {
    const ok = await confirm({
      title: `Remove the ${name} account`,
      confirmLabel: "Remove",
      destructive: true,
      body: <p>The {name} button is hidden everywhere until the account is added again. Passes already on phones stay there.</p>,
    });
    if (ok && await send({ action: "remove", provider }, `Removed. The ${name} button is hidden.`) && provider === "GOOGLE") setIssuerId("");
  }

  return (
    <section className={`panel ${styles.panel}`} aria-labelledby="wallet-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow"><WalletCards aria-hidden="true" size={14} /> Tickets</p>
          <h2 id="wallet-heading">Wallet passes</h2>
        </div>
      </div>
      <p className={styles.text}>An optional button beside each ticket. Nothing shows until an account is added here and Wallet passes is turned on for an event.</p>

      <h3 className={styles.subheading}>Apple Wallet</h3>
      <p className={styles.status}>
        <span className={`status-chip ${apple.ready ? "green" : "neutral"}`}>{apple.ready ? "Ready" : apple.expired ? "Expired" : "Not set up"}</span>
        {apple.passTypeId && <span>{apple.passTypeId}</span>}
        {apple.expiresAt && <span>Certificate expires {day(apple.expiresAt)}</span>}
      </p>
      <ol className={styles.steps}>
        <li>Download the request file.</li>
        <li>In your Apple Developer account, open Certificates, Identifiers &amp; Profiles, then Identifiers. Add a Pass Type ID.</li>
        <li>Open that Pass Type ID, choose Create Certificate, upload the request file and download the certificate.</li>
        <li>Upload the certificate (.cer) here.</li>
      </ol>
      <div className={styles.actions}>
        <button className="secondary-button" disabled={busy} onClick={() => void makeRequest()} type="button">Download request file</button>
        {(apple.passTypeId || apple.requestPending) && <button className="secondary-button" disabled={busy} onClick={() => void remove("APPLE", "Apple Wallet")} type="button">Remove Apple account</button>}
      </div>
      {apple.requestPending && (
        <label className={styles.field}>
          Certificate from Apple (.cer)
          <input accept=".cer,.pem,.crt" disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void uploadCertificate(file); }} type="file" />
        </label>
      )}

      <h3 className={styles.subheading}>Google Wallet</h3>
      <p className={styles.status}>
        <span className={`status-chip ${google.ready ? "green" : "neutral"}`}>{google.ready ? "Ready" : "Not set up"}</span>
        {google.clientEmail && <span>{google.clientEmail}</span>}
      </p>
      <form onSubmit={saveGoogle}>
        <label className={styles.field}>
          Issuer ID
          <input autoComplete="off" disabled={busy} inputMode="numeric" name="wallet-google-issuer" onChange={(event) => setIssuerId(event.target.value)} required value={issuerId} />
        </label>
        <label className={styles.field}>
          Service account key (.json)
          <input accept=".json,application/json" disabled={busy} name="wallet-google-key" onChange={(event) => setKeyChosen(Boolean(event.target.files?.length))} required type="file" />
        </label>
        <div className={styles.actions}>
          <button className="primary-button" disabled={busy} type="submit">Save Google account</button>
          {google.ready && <button className="secondary-button" disabled={busy} onClick={() => void remove("GOOGLE", "Google Wallet")} type="button">Remove Google account</button>}
        </div>
      </form>

      <div aria-live="polite" className={styles.messages}>
        {error && <p className="form-error" role="alert">{error}</p>}
        {notice && <p className="inline-notice">{notice}</p>}
      </div>
      {confirmDialog}
    </section>
  );
}

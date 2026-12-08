"use client";

import { useEffect, useRef, useState } from "react";
import { ImageIcon } from "lucide-react";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import type { AiImageSettingsView } from "@/modules/image-generation/key-settings";
import styles from "./ai-image-settings-panel.module.css";

const ENDPOINT = "/api/admin/platform-settings/ai-images";
const when = (iso: string) => formatInConferenceTime(iso, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * The OpenAI key and monthly cap for the AI header image generator (#1913 part 2) on Platform settings. Only a system
 * administrator reaches the page and every route checks again. The key goes to the server once and never comes back: the
 * page only holds "connected", the last 4 characters, who set it and when.
 */
export function AiImageSettingsPanel({ initial }: { initial: AiImageSettingsView }) {
  const [settings, setSettings] = useState(initial);
  const [editing, setEditing] = useState(!initial.connected);
  const [key, setKey] = useState("");
  const [cap, setCap] = useState(String(initial.monthlyCap));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [keyError, setKeyError] = useState("");
  const [notice, setNotice] = useState("");
  const { confirm, confirmDialog } = useConfirm();
  const keyRef = useRef<HTMLInputElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const replaceRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<"key" | "messages" | "replace" | null>(null);
  // The clicked button disappears when the view swaps, so move focus to what replaces it.
  useEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    if (target === "key") keyRef.current?.focus();
    else if (target === "replace") replaceRef.current?.focus();
    else messagesRef.current?.focus();
  }, [editing, notice]);
  useUnsavedChangesGuard(editing && key.trim() !== "", "The key has not been saved. Leave and discard it?");

  async function call(body: unknown, method: "PUT" | "PATCH" | "DELETE", onError: (message: string) => void = setError) {
    setBusy(true);
    setError("");
    setKeyError("");
    setNotice("");
    try {
      const response = await submitJson(ENDPOINT, body, { method, init: { cache: "no-store" } });
      const data = response.body as { settings?: AiImageSettingsView; message?: string } | null;
      if (!response.ok || !data?.settings) {
        onError(data?.message ?? "That could not be saved. Try again.");
        return null;
      }
      setSettings(data.settings);
      setCap(String(data.settings.monthlyCap));
      return data;
    } catch {
      onError("That could not be saved. Try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function saveKey(event: React.FormEvent) {
    event.preventDefault();
    const data = await call({ key }, "PUT", setKeyError);
    if (!data) return;
    setKey("");
    focusAfter.current = "messages";
    setEditing(false);
    setNotice("Saved. Event editors now see Generate header image on the banner.");
  }

  async function remove() {
    const ok = await confirm({
      title: "Remove the image generator key",
      confirmLabel: "Remove the key",
      destructive: true,
      body: <p>The Generate header image button is hidden for everyone until a key is saved again. Images already made stay in the library.</p>,
    });
    if (!ok) return;
    const data = await call(undefined, "DELETE");
    if (data) {
      focusAfter.current = "messages";
      setEditing(true);
      setNotice("Removed. The Generate header image button is hidden.");
    }
  }

  async function saveCap(event: React.FormEvent) {
    event.preventDefault();
    const data = await call({ monthlyCap: Number(cap) }, "PATCH");
    if (data) setNotice("Saved. The monthly limit is changed.");
  }

  return (
    <section className={`panel ${styles.panel}`} aria-labelledby="ai-images-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow"><ImageIcon aria-hidden="true" size={14} /> Event pages</p>
          <h2 id="ai-images-heading">Header image generator</h2>
        </div>
      </div>
      <p className={`field-help ${styles.help}`}>
        Lets event editors make banner pictures from a short description, using OpenAI. Each picture counts against a monthly limit. Only the description staff type is sent, never anyone&apos;s details.
      </p>

      <p className={styles.status}>
        <span className={`status-chip ${settings.connected ? "green" : "neutral"}`}>{settings.connected ? "Connected" : "Not connected"}</span>
        {settings.connected && settings.last4 && <span>Key ends in <strong>{settings.last4}</strong></span>}
        {settings.connected && settings.setAt && <span>Set {when(settings.setAt)}{settings.setByName ? ` by ${settings.setByName}` : ""}</span>}
      </p>

      {editing ? (
        <form onSubmit={saveKey}>
          <div className={styles.field}>
            <label htmlFor="ai-image-key">OpenAI key</label>
            <input
              aria-describedby={`ai-image-key-help${keyError ? " ai-image-key-error" : ""}`}
              aria-invalid={keyError ? true : undefined}
              autoComplete="off"
              disabled={busy}
              id="ai-image-key"
              name="ai-image-key"
              onChange={(event) => { setKey(event.target.value); setKeyError(""); }}
              placeholder="sk-..."
              ref={keyRef}
              required
              spellCheck={false}
              type="password"
              value={key}
            />
            <small className={`field-help ${styles.help}`} id="ai-image-key-help">Paste the key from your OpenAI account. It is stored encrypted and is never shown again.</small>
            {keyError && <p className="form-error" id="ai-image-key-error" role="alert">{keyError}</p>}
          </div>
          <div className={styles.actions}>
            <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save key"}</button>
            {settings.connected && <button className="secondary-button" disabled={busy} onClick={() => { focusAfter.current = "replace"; setEditing(false); setKey(""); setKeyError(""); }} type="button">Cancel</button>}
          </div>
        </form>
      ) : (
        <div className={styles.actions}>
          <button className="secondary-button" disabled={busy} onClick={() => { focusAfter.current = "key"; setEditing(true); }} ref={replaceRef} type="button">Replace</button>
          <button className="secondary-button" disabled={busy} onClick={() => void remove()} type="button">Remove</button>
        </div>
      )}

      <form className={styles.capRow} onSubmit={saveCap}>
        <label>
          Images allowed each month
          <input aria-describedby="ai-image-cap-help" disabled={busy} inputMode="numeric" max={500} min={0} onChange={(event) => setCap(event.target.value)} type="number" value={cap} />
        </label>
        <button className="secondary-button" disabled={busy || cap === String(settings.monthlyCap)} type="submit">Save limit</button>
      </form>
      <small className={`field-help ${styles.help}`} id="ai-image-cap-help">
        Used so far this month: <strong>{settings.usedThisMonth}</strong> of {settings.monthlyCap}. Counted per picture made, for the whole conference. Zero turns generating off.
      </small>

      <div className={styles.messages} ref={messagesRef} tabIndex={-1}>
        {error && <p className="form-error" role="alert">{error}</p>}
        {notice && <p className="inline-notice" role="status">{notice}</p>}
      </div>
      {confirmDialog}
    </section>
  );
}

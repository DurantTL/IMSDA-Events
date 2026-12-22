"use client";

import { useState, type FormEvent } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { FormErrorSummary, useFormErrorSummary } from "@/components/form-error-summary";
import { ListPager } from "@/components/list-pager";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { paginate } from "@/lib/pagination";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import {
  API_KEY_DEFAULT_OVERLAP_HOURS,
  API_KEY_MAX_LIFETIME_DAYS,
  API_KEY_MAX_OVERLAP_HOURS,
  API_KEY_PARTNER_NAME_MAX,
  apiCapabilityDefinitions,
} from "@/modules/external-api/capabilities";
import type { ApiKeyStatus, ApiKeyView } from "@/modules/external-api/repository";
import styles from "./api-keys-workspace.module.css";

const PAGE_SIZE = 25;
const failedMessage = "The change could not be saved.";

const statusLooks: Record<ApiKeyStatus, { label: string; tone: string }> = {
  active: { label: "Active", tone: "green" },
  replaced: { label: "Replaced, still working", tone: "gold" },
  expired: { label: "Expired", tone: "gray" },
  revoked: { label: "Revoked", tone: "coral" },
};

const when = (value: string) => formatInConferenceTime(value, { dateStyle: "medium", timeStyle: "short" });
const capabilityLabel = (key: string) => apiCapabilityDefinitions.find((definition) => definition.key === key)?.label ?? key;

type NewKey = { key: string; partnerName: string };
type Pending = { type: "rotate" | "revoke"; apiKey: ApiKeyView };

async function send(url: string, body?: unknown) {
  const response = await fetch(url, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof result.message === "string" ? result.message : failedMessage);
  return result;
}

/**
 * System management > API keys (#124). The full key is held only in this component's memory, shown once after create or
 * rotate, and dropped when dismissed. The server checks the system administrator role on every request.
 */
export function ApiKeysWorkspace({ initialApiKeys, events }: { initialApiKeys: ApiKeyView[]; events: Array<{ id: string; name: string }> }) {
  const [apiKeys, setApiKeys] = useState(initialApiKeys);
  const [partnerName, setPartnerName] = useState("");
  const [lifetimeDays, setLifetimeDays] = useState("");
  const [eventIds, setEventIds] = useState<string[]>([]);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [newKey, setNewKey] = useState<NewKey | null>(null);
  const [copied, setCopied] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [rotateDays, setRotateDays] = useState("");
  const [overlapHours, setOverlapHours] = useState(String(API_KEY_DEFAULT_OVERLAP_HOURS));
  const [dialogError, setDialogError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();

  const dirty = Boolean(partnerName || lifetimeDays || eventIds.length || capabilities.length);
  useUnsavedChangesGuard(
    dirty || newKey !== null,
    newKey ? "The new key will not be shown again. Leave this page?" : undefined,
  );

  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]);

  async function refresh() {
    const response = await fetch("/api/admin/api-keys", { cache: "no-store" });
    const result = await response.json().catch(() => ({}));
    if (response.ok && Array.isArray(result.apiKeys)) setApiKeys(result.apiKeys);
    else setNotice("The list could not be refreshed. Reload the page.");
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const problems = [
      partnerName.trim().length < 2 && { targetId: "api-key-partner", message: "Enter the partner's name." },
      eventIds.length === 0 && { targetId: "api-key-events", message: "Choose at least one event." },
      capabilities.length === 0 && { targetId: "api-key-capabilities", message: "Choose at least one thing the key may do." },
      !(Number.isInteger(Number(lifetimeDays)) && Number(lifetimeDays) >= 1 && Number(lifetimeDays) <= API_KEY_MAX_LIFETIME_DAYS)
        && { targetId: "api-key-days", message: `Enter how many days the key should last, from 1 to ${API_KEY_MAX_LIFETIME_DAYS}.` },
    ].filter((problem) => problem !== false);
    if (problems.length) {
      showSummary(problems);
      return;
    }
    clearSummary();
    setBusy(true);
    setNotice("");
    try {
      const result = await send("/api/admin/api-keys", { partnerName, eventIds, capabilities, lifetimeDays: Number(lifetimeDays) });
      setNewKey({ key: result.key, partnerName: result.apiKey.partnerName });
      setCopied("");
      setPartnerName("");
      setLifetimeDays("");
      setEventIds([]);
      setCapabilities([]);
      setPage(1);
      await refresh();
    } catch (caught) {
      showSummary([{ targetId: null, message: caught instanceof Error ? caught.message : failedMessage }]);
    } finally {
      setBusy(false);
    }
  }

  function ask(type: Pending["type"], apiKey: ApiKeyView) {
    setDialogError("");
    setRotateDays("");
    setOverlapHours(String(API_KEY_DEFAULT_OVERLAP_HOURS));
    setPending({ type, apiKey });
  }

  async function confirm() {
    if (!pending || busy) return;
    setBusy(true);
    setDialogError("");
    setNotice("");
    try {
      const base = `/api/admin/api-keys/${encodeURIComponent(pending.apiKey.id)}`;
      if (pending.type === "rotate") {
        const result = await send(`${base}/rotate`, {
          lifetimeDays: rotateDays.trim() === "" ? undefined : Number(rotateDays),
          overlapHours: overlapHours.trim() === "" ? undefined : Number(overlapHours),
        });
        setNewKey({ key: result.key, partnerName: result.apiKey.partnerName });
        setCopied("");
        setPage(1);
      } else {
        await send(`${base}/revoke`);
        setNotice(`The key ${pending.apiKey.prefix} is revoked.`);
      }
      setPending(null);
      await refresh();
    } catch (caught) {
      setDialogError(caught instanceof Error ? caught.message : failedMessage);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!newKey) return;
    try {
      await navigator.clipboard.writeText(newKey.key);
      setCopied("Copied.");
    } catch {
      setCopied("Copying did not work. Select the key and copy it.");
    }
  }

  const slice = paginate(apiKeys, page, PAGE_SIZE);

  return (
    <div className="page-stack">
      {newKey && (
        <section aria-labelledby="api-key-new" className={`panel ${styles.panel}`} data-testid="new-api-key">
          <h2 className={styles.heading} id="api-key-new">New key for {newKey.partnerName}</h2>
          <p className={styles.text} role="status">Copy it now and send it to the partner safely. It is shown only this once and cannot be recovered.</p>
          <code className={styles.secret} translate="no">{newKey.key}</code>
          <div className={styles.actions}>
            <button className="primary-button" onClick={() => void copy()} type="button">Copy key</button>
            <button className="secondary-button" onClick={() => setNewKey(null)} type="button">I have saved it</button>
          </div>
          <p aria-live="polite" className={styles.text}>{copied}</p>
        </section>
      )}

      <section aria-labelledby="api-key-create" className={`panel ${styles.panel}`}>
        <h2 className={styles.heading} id="api-key-create">Create a key</h2>
        <form className={styles.form} noValidate onSubmit={(event) => void create(event)}>
          {summaryItems.length > 0 && <FormErrorSummary action="creating the key" items={summaryItems} ref={summaryRef} />}
          <label className={styles.field}>
            Partner name
            <input autoComplete="off" id="api-key-partner" maxLength={API_KEY_PARTNER_NAME_MAX} onChange={(event) => setPartnerName(event.target.value)} value={partnerName} />
          </label>
          <fieldset className={`${styles.group} ${styles.events}`} id="api-key-events">
            <legend>Events this key may reach</legend>
            {events.length === 0 && <p className={styles.text}>There are no events yet. Create an event first.</p>}
            {events.map((entry) => (
              <label className={styles.choice} key={entry.id}>
                <input checked={eventIds.includes(entry.id)} onChange={() => setEventIds((current) => toggle(current, entry.id))} type="checkbox" />
                <span translate="no">{entry.name}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className={styles.group} id="api-key-capabilities">
            <legend>What the key may do</legend>
            {apiCapabilityDefinitions.map((definition) => (
              <label className={styles.choice} key={definition.key}>
                <input checked={capabilities.includes(definition.key)} onChange={() => setCapabilities((current) => toggle(current, definition.key))} type="checkbox" />
                <span><strong>{definition.label}.</strong> {definition.description}</span>
              </label>
            ))}
          </fieldset>
          <label className={styles.field}>
            Expires after (days, at most {API_KEY_MAX_LIFETIME_DAYS})
            <input id="api-key-days" inputMode="numeric" max={API_KEY_MAX_LIFETIME_DAYS} min={1} onChange={(event) => setLifetimeDays(event.target.value)} type="number" value={lifetimeDays} />
          </label>
          <div className={styles.actions}>
            <button className={newKey ? "secondary-button" : "primary-button"} disabled={busy} type="submit">{busy && !pending ? "Saving…" : "Create key"}</button>
          </div>
        </form>
      </section>

      {notice && <p className="inline-notice" role="status">{notice}</p>}

      <section aria-labelledby="api-key-list" className={styles.panel}>
        <h2 className={styles.heading} id="api-key-list">Keys</h2>
        {apiKeys.length === 0 ? (
          <EmptyState announce={false} className="empty-state" title="No API keys yet">No partner system can connect until you create a key above.</EmptyState>
        ) : (
          <ul className={styles.list}>
            {slice.items.map((apiKey) => (
              <li className={`panel ${styles.panel}`} data-status={apiKey.status} key={apiKey.id}>
                <div className={styles.title}>
                  <h3 className={styles.heading} translate="no">{apiKey.partnerName}</h3>
                  <span className={`status-chip ${statusLooks[apiKey.status].tone}`}>{statusLooks[apiKey.status].label}</span>
                </div>
                <p className={styles.text}>Key starts with <code translate="no">{apiKey.prefix}</code></p>
                <p className={styles.text}>May: {apiKey.capabilities.map(capabilityLabel).join(", ")}</p>
                <p className={styles.text}>Events (give the partner the ID): <span translate="no">{apiKey.events.map((entry) => `${entry.name} (${entry.id})`).join(", ") || "None"}</span></p>
                <p className={styles.text}>
                  Created {when(apiKey.createdAt)}{apiKey.createdByName ? ` by ${apiKey.createdByName}` : ""}.{" "}
                  {apiKey.revokedAt ? `Revoked ${when(apiKey.revokedAt)}.` : `${apiKey.status === "expired" ? "Expired" : "Stops working"} ${when(apiKey.expiresAt)}.`}{" "}
                  {apiKey.lastUsedAt ? `Last used ${when(apiKey.lastUsedAt)}.` : "Never used."}
                  {apiKey.replacedByPrefix ? ` Replaced by ${apiKey.replacedByPrefix}.` : ""}
                </p>
                {(apiKey.status === "active" || apiKey.status === "replaced") && (
                  <div className={styles.actions}>
                    {apiKey.status === "active" && (
                      <button aria-label={`Rotate the key ${apiKey.prefix} for ${apiKey.partnerName}`} className="secondary-button" disabled={busy} onClick={() => ask("rotate", apiKey)} type="button">Rotate</button>
                    )}
                    <button aria-label={`Revoke the key ${apiKey.prefix} for ${apiKey.partnerName}`} className="secondary-button" disabled={busy} onClick={() => ask("revoke", apiKey)} type="button">Revoke</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <ListPager label="API key pages" noun="keys" nounOne="key" onPage={setPage} slice={slice} />
      </section>

      <ConfirmDialog
        busy={busy}
        busyLabel="Saving…"
        confirmLabel={pending?.type === "rotate" ? "Rotate key" : "Revoke key"}
        destructive={pending?.type === "revoke"}
        error={dialogError}
        onCancel={() => { setPending(null); setDialogError(""); }}
        onConfirm={() => void confirm()}
        open={pending !== null}
        title={pending?.type === "rotate" ? "Rotate this key?" : "Revoke this key?"}
      >
        {pending?.type === "revoke" && (
          <p>The key <code translate="no">{pending.apiKey.prefix}</code> for {pending.apiKey.partnerName} stops working at once. This cannot be undone.</p>
        )}
        {pending?.type === "rotate" && (
          <div className={styles.form}>
            <p className={styles.text}>You get a new key with the same events and permissions. The old key keeps working for the hours below, so the partner can switch over.</p>
            <label className={styles.field}>
              New key expires after (days, at most {API_KEY_MAX_LIFETIME_DAYS})
              <input inputMode="numeric" max={API_KEY_MAX_LIFETIME_DAYS} min={1} onChange={(event) => setRotateDays(event.target.value)} type="number" value={rotateDays} />
            </label>
            <label className={styles.field}>
              Old key keeps working for (hours, at most {API_KEY_MAX_OVERLAP_HOURS})
              <input inputMode="numeric" max={API_KEY_MAX_OVERLAP_HOURS} min={0} onChange={(event) => setOverlapHours(event.target.value)} type="number" value={overlapHours} />
            </label>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}

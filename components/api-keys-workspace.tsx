"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { FieldError, fieldErrorProps } from "@/components/field-error";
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
type FieldErrors = Partial<Record<"partner" | "events" | "capabilities" | "days" | "rotateDays" | "overlapHours", string>>;

const wholeBetween = (value: string, lowest: number, highest: number) =>
  value.trim() !== "" && Number.isInteger(Number(value)) && Number(value) >= lowest && Number(value) <= highest;
const daysMessage = `Enter how many days the key should last, from 1 to ${API_KEY_MAX_LIFETIME_DAYS}.`;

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
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const newKeyHeading = useRef<HTMLHeadingElement>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  /** Where focus goes after the next render, once the button that was pressed is gone or closed. */
  const focusNext = useRef<"notice" | "list" | null>(null);

  // Runs after a closing dialog has given focus back, so this wins.
  useEffect(() => {
    if (!newKey) return;
    newKeyHeading.current?.scrollIntoView?.({ block: "start" });
    newKeyHeading.current?.focus({ preventScroll: true });
  }, [newKey]);
  useEffect(() => {
    if (!focusNext.current) return;
    const target = focusNext.current === "notice" ? noticeRef.current : listHeading.current;
    if (!target) return;
    focusNext.current = null;
    target.scrollIntoView?.({ block: "nearest" });
    target.focus({ preventScroll: true });
  });

  function fixed(field: keyof FieldErrors, targetId: string) {
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    clearSummaryField(targetId);
  }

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
    // One unsaved key at a time: a second would replace the first on screen before it was copied.
    if (busy || newKey) return;
    const found: FieldErrors = {
      partner: partnerName.trim().length < 2 ? "Enter the partner's name." : undefined,
      events: eventIds.length === 0 ? "Choose at least one event." : undefined,
      capabilities: capabilities.length === 0 ? "Choose at least one thing the key may do." : undefined,
      days: wholeBetween(lifetimeDays, 1, API_KEY_MAX_LIFETIME_DAYS) ? undefined : daysMessage,
    };
    setFieldErrors(found);
    const problems = ([
      ["api-key-partner", found.partner],
      ["api-key-events", found.events],
      ["api-key-capabilities", found.capabilities],
      ["api-key-days", found.days],
    ] as const).flatMap(([targetId, message]) => (message ? [{ targetId, message }] : []));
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
    if (type === "rotate" && newKey) return;
    setFieldErrors({});
    setDialogError("");
    setRotateDays("");
    setOverlapHours(String(API_KEY_DEFAULT_OVERLAP_HOURS));
    setPending({ type, apiKey });
  }

  async function confirm() {
    if (!pending || busy) return;
    if (pending.type === "rotate") {
      const days = wholeBetween(rotateDays, 1, API_KEY_MAX_LIFETIME_DAYS) ? undefined : daysMessage;
      const hours = wholeBetween(overlapHours, 0, API_KEY_MAX_OVERLAP_HOURS)
        ? undefined
        : `Enter how many hours the old key should keep working, from 0 to ${API_KEY_MAX_OVERLAP_HOURS}.`;
      setFieldErrors({ rotateDays: days, overlapHours: hours });
      if (days || hours) {
        const count = [days, hours].filter(Boolean).length;
        setDialogError(`${count} ${count === 1 ? "thing" : "things"} to fix before rotating the key.`);
        document.getElementById(days ? "api-key-rotate-days" : "api-key-rotate-hours")?.focus();
        return;
      }
    }
    setBusy(true);
    setDialogError("");
    setNotice("");
    try {
      const base = `/api/admin/api-keys/${encodeURIComponent(pending.apiKey.id)}`;
      if (pending.type === "rotate") {
        const result = await send(`${base}/rotate`, {
          lifetimeDays: Number(rotateDays),
          overlapHours: Number(overlapHours),
        });
        setNewKey({ key: result.key, partnerName: result.apiKey.partnerName });
        setCopied("");
        setPage(1);
      } else {
        await send(`${base}/revoke`);
        setNotice(`The key ${pending.apiKey.prefix} is revoked.`);
        focusNext.current = "notice";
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
          <h2 className={`${styles.heading} ${styles.newKeyHeading}`} id="api-key-new" ref={newKeyHeading} tabIndex={-1}>New key for <span translate="no">{newKey.partnerName}</span></h2>
          <p className={styles.text} role="status">Copy it now and send it to the partner safely. It is shown only this once and cannot be recovered.</p>
          <code className={styles.secret} translate="no">{newKey.key}</code>
          <div className={styles.actions}>
            <button className="primary-button" onClick={() => void copy()} type="button">Copy key</button>
            <button className="secondary-button" onClick={() => { setNewKey(null); focusNext.current = "list"; }} type="button">I have saved it</button>
          </div>
          <p aria-live="polite" className={styles.text}>{copied}</p>
        </section>
      )}

      <section aria-labelledby="api-key-create" className={`panel ${styles.panel}`}>
        <h2 className={styles.heading} id="api-key-create">Create a key</h2>
        <form className={styles.form} noValidate onSubmit={(event) => void create(event)}>
          {summaryItems.length > 0 && <FormErrorSummary action="creating the key" items={summaryItems} ref={summaryRef} />}
          <div className={styles.field}>
            <label htmlFor="api-key-partner">Partner name</label>
            <input {...fieldErrorProps("api-key-partner-error", fieldErrors.partner)} autoComplete="off" id="api-key-partner" maxLength={API_KEY_PARTNER_NAME_MAX} onChange={(event) => { setPartnerName(event.target.value); fixed("partner", "api-key-partner"); }} value={partnerName} />
            <FieldError id="api-key-partner-error">{fieldErrors.partner}</FieldError>
          </div>
          <fieldset {...fieldErrorProps("api-key-events-error", fieldErrors.events)} className={styles.group} id="api-key-events">
            <legend>Events this key may reach</legend>
            {events.length === 0 && <p className={styles.text}>There are no events yet. Create an event first.</p>}
            <div className={styles.events}>
              {events.map((entry) => (
                <label className={styles.choice} key={entry.id}>
                  <input checked={eventIds.includes(entry.id)} onChange={() => { setEventIds((current) => toggle(current, entry.id)); fixed("events", "api-key-events"); }} type="checkbox" />
                  <span translate="no">{entry.name}</span>
                </label>
              ))}
            </div>
            <FieldError id="api-key-events-error">{fieldErrors.events}</FieldError>
          </fieldset>
          <fieldset {...fieldErrorProps("api-key-capabilities-error", fieldErrors.capabilities)} className={styles.group} id="api-key-capabilities">
            <legend>What the key may do</legend>
            {apiCapabilityDefinitions.map((definition) => (
              <label className={styles.choice} key={definition.key}>
                <input checked={capabilities.includes(definition.key)} onChange={() => { setCapabilities((current) => toggle(current, definition.key)); fixed("capabilities", "api-key-capabilities"); }} type="checkbox" />
                <span><strong>{definition.label}.</strong> {definition.description}</span>
              </label>
            ))}
            <FieldError id="api-key-capabilities-error">{fieldErrors.capabilities}</FieldError>
          </fieldset>
          <div className={styles.field}>
            <label htmlFor="api-key-days">Expires after (days, at most {API_KEY_MAX_LIFETIME_DAYS})</label>
            <input {...fieldErrorProps("api-key-days-error", fieldErrors.days)} id="api-key-days" inputMode="numeric" max={API_KEY_MAX_LIFETIME_DAYS} min={1} onChange={(event) => { setLifetimeDays(event.target.value); fixed("days", "api-key-days"); }} type="number" value={lifetimeDays} />
            <FieldError id="api-key-days-error">{fieldErrors.days}</FieldError>
          </div>
          {newKey && <p className={styles.text}>Save the new key above and press &ldquo;I have saved it&rdquo; before creating or rotating another.</p>}
          <div className={styles.actions}>
            <button className={newKey ? "secondary-button" : "primary-button"} disabled={busy || newKey !== null} type="submit">{busy && !pending ? "Saving…" : "Create key"}</button>
          </div>
        </form>
      </section>

      {notice && <p className="inline-notice" ref={noticeRef} role="status" tabIndex={-1}>{notice}</p>}

      <section aria-labelledby="api-key-list" className={styles.panel}>
        <h2 className={styles.heading} id="api-key-list" ref={listHeading} tabIndex={-1}>Keys</h2>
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
                  {apiKey.replacedByPrefix && <> Replaced by <code translate="no">{apiKey.replacedByPrefix}</code>.</>}
                </p>
                {(apiKey.status === "active" || apiKey.status === "replaced") && (
                  <div className={styles.actions}>
                    {apiKey.status === "active" && (
                      <button aria-label={`Rotate the key ${apiKey.prefix} for ${apiKey.partnerName}`} className="secondary-button" disabled={busy || newKey !== null} onClick={() => ask("rotate", apiKey)} type="button">Rotate</button>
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
          <p>The key <code translate="no">{pending.apiKey.prefix}</code> for <span translate="no">{pending.apiKey.partnerName}</span> stops working at once. This cannot be undone.</p>
        )}
        {pending?.type === "rotate" && (
          <div className={styles.form}>
            <p className={styles.text}>For <span translate="no">{pending.apiKey.partnerName}</span>. You get a new key with the same events and permissions. The old key keeps working for the hours below, so the partner can switch over.</p>
            <div className={styles.field}>
              <label htmlFor="api-key-rotate-days">New key expires after (days, at most {API_KEY_MAX_LIFETIME_DAYS})</label>
              <input {...fieldErrorProps("api-key-rotate-days-error", fieldErrors.rotateDays)} id="api-key-rotate-days" inputMode="numeric" max={API_KEY_MAX_LIFETIME_DAYS} min={1} onChange={(event) => { setRotateDays(event.target.value); setFieldErrors((current) => ({ ...current, rotateDays: undefined })); setDialogError(""); }} type="number" value={rotateDays} />
              <FieldError id="api-key-rotate-days-error">{fieldErrors.rotateDays}</FieldError>
            </div>
            <div className={styles.field}>
              <label htmlFor="api-key-rotate-hours">Old key keeps working for (hours, at most {API_KEY_MAX_OVERLAP_HOURS})</label>
              <input {...fieldErrorProps("api-key-rotate-hours-error", fieldErrors.overlapHours)} id="api-key-rotate-hours" inputMode="numeric" max={API_KEY_MAX_OVERLAP_HOURS} min={0} onChange={(event) => { setOverlapHours(event.target.value); setFieldErrors((current) => ({ ...current, overlapHours: undefined })); setDialogError(""); }} type="number" value={overlapHours} />
              <FieldError id="api-key-rotate-hours-error">{fieldErrors.overlapHours}</FieldError>
            </div>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}

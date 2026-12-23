"use client";

import { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, savedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { eventSiteAddressInputSchema, eventSiteAddressSchema, EVENT_SITE_ADDRESS_MAX } from "@/modules/events/event-site-address";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import styles from "@/components/event-website-panel.module.css";

type Settings = { address: string; useForLinks: boolean };

/** The event website's own address (#2330). Shown only while the server has a base domain set. */
export function EventWebsiteAddressPanel({ eventId, initial, baseDomain, mainOrigin, canEdit, websiteOn }: {
  eventId: string;
  initial: Settings;
  baseDomain: string;
  /** The main site's address; an event address has the same scheme and port. */
  mainOrigin: string;
  /** System administrators only. */
  canEdit: boolean;
  websiteOn: boolean;
}) {
  const [saved, setSaved] = useState(initial);
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [fieldProblem, setFieldProblem] = useState("");
  const [notice, setNotice] = useState("");
  /** The question being asked before a save: changing a saved name, or taking one from an archived event. */
  const [asking, setAsking] = useState<null | { kind: "change" } | { kind: "takeOver"; message: string }>(null);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  /** Counts the times focus must return to the name, because the button that had it is now disabled. */
  const [focusRequest, setFocusRequest] = useState(0);
  const focusName = () => setFocusRequest((count) => count + 1);
  // An effect, so it runs after a closing dialog has given focus back to that button.
  useEffect(() => {
    if (focusRequest) document.getElementById("website-address")?.focus();
  }, [focusRequest]);
  const name = value.address.trim().toLowerCase();
  const nameChanged = name !== saved.address;
  const dirty = nameChanged || value.useForLinks !== saved.useForLinks;
  useUnsavedChangesGuard(canEdit && dirty, "The website address is not saved. Leave and discard it?");
  const host = saved.address ? `${saved.address}.${baseDomain}` : "";
  const { protocol, port } = new URL(mainOrigin);
  const url = `${protocol}//${host}${port ? `:${port}` : ""}`;

  function change(next: Settings) {
    setValue(next);
    setFieldProblem("");
    setNotice("");
    clearSummary();
  }

  function refuse(message: string, field: boolean) {
    setFieldProblem(field ? message : "");
    showSummary([{ targetId: field ? "website-address" : null, message: field ? summaryMessage("Address name", message) : message }]);
  }

  async function save(takeOver = false) {
    setAsking(null);
    setSaving(true);
    try {
      const body = { address: name, useForLinks: !nameChanged && value.useForLinks, ...(takeOver ? { takeOver: true } : {}) };
      const response = await submitJson(`/api/events/${eventId}/content/website/address`, body, { method: "PUT" });
      if (response.unavailable) {
        refuse(unavailableMessage(response), false);
        return;
      }
      const result = response.body as Partial<Settings> & { error?: string; message?: string };
      if (result.error === "ADDRESS_HELD_BY_ARCHIVED" && result.message) {
        setAsking({ kind: "takeOver", message: result.message });
        return;
      }
      if (!response.ok || result.address === undefined) {
        refuse(result.message ?? "The address could not be saved.", result.error === "ADDRESS_TAKEN" || result.error === "ADDRESS_RESERVED" || result.error === "INVALID_ADDRESS");
        return;
      }
      const next = { address: result.address, useForLinks: result.useForLinks === true };
      setSaved(next);
      setValue(next);
      setNotice(savedMessage());
      focusName();
    } finally {
      setSaving(false);
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setFieldProblem("");
    setNotice("");
    clearSummary();
    if (!eventSiteAddressInputSchema.safeParse({ address: name, useForLinks: value.useForLinks }).success) {
      refuse(eventSiteAddressSchema.safeParse(name).error?.issues[0]?.message ?? "Review the address name.", true);
      return;
    }
    if (saved.address && nameChanged) setAsking({ kind: "change" });
    else void save();
  }

  return (
    <section className={`panel ${styles.panel}`} id="event-content-website-address" aria-labelledby="event-website-address-title">
      <div className="section-heading">
        <div>
          <h2 id="event-website-address-title">Website address</h2>
          <p>Gives the event website its own address. Sign-in and registration stay on the main site.</p>
        </div>
      </div>
      {host ? (
        <>
          <p className={styles.help}>
            Full address: <a className={styles.link} href={url} target="_blank" rel="noreferrer">{url}</a>
          </p>
          {!websiteOn && <p className={styles.help}>The event website is off, so this address sends visitors to the main site.</p>}
          <p className={styles.help}>The address works only after both of these are done:</p>
          <ol className={styles.steps}>
            <li>A DNS record for {host} that points to this server, proxied through Cloudflare.</li>
            <li>{host} added to this site&apos;s domains on the server, with its certificate.</li>
          </ol>
          <p className={styles.help}>{saved.useForLinks ? "Shared links use this address." : "Shared links still use the main site."}</p>
        </>
      ) : (
        <p className={styles.help}>No address is set.{!canEdit && " A system administrator can set one."}</p>
      )}
      {canEdit && (
        <form className="form-stack" onSubmit={submit} noValidate>
          {summaryItems.length > 0 && <FormErrorSummary ref={summaryRef} items={summaryItems} />}
          <label className={styles.addressField}>
            Address name, before .{baseDomain}
            <input
              {...fieldErrorProps("website-address-error", fieldProblem, "website-address-hint")}
              autoCapitalize="none"
              autoComplete="off"
              id="website-address"
              maxLength={EVENT_SITE_ADDRESS_MAX}
              onChange={(event) => change({ ...value, address: event.target.value })}
              readOnly={saving}
              spellCheck={false}
              value={value.address}
            />
            <small id="website-address-hint">Lowercase letters, numbers and hyphens. Leave it empty to remove the address.</small>
            <FieldError id="website-address-error">{fieldProblem}</FieldError>
          </label>
          <label className="message-enabled-toggle">
            <input
              type="checkbox"
              checked={!nameChanged && value.useForLinks}
              disabled={saving || !saved.address || nameChanged}
              onChange={(event) => change({ ...value, useForLinks: event.target.checked })}
            />
            <span>
              <strong>Address is working: use it for shared links</strong>
              <small>Turn on after the address opens in a browser. A new or changed name starts with this off.</small>
            </span>
          </label>
          <div className={styles.footer}>
            <button className="secondary-button" type="submit" disabled={saving || !dirty}>
              <Save size={16} aria-hidden="true" /> {saving ? "Saving…" : "Save website address"}
            </button>
          </div>
          <FormMessage tone="success" message={notice} />
        </form>
      )}
      <ConfirmDialog
        confirmLabel={asking?.kind === "takeOver" ? "Take over the name" : name ? "Change the address" : "Remove the address"}
        destructive
        onCancel={() => { setAsking(null); focusName(); }}
        onConfirm={() => void save(asking?.kind === "takeOver")}
        open={asking !== null}
        title={asking?.kind === "takeOver" ? "Take over this name?" : name ? "Change the website address?" : "Remove the website address?"}
      >
        <p>
          {asking?.kind === "takeOver"
            ? asking.message
            : `Links people already have to ${host} stop opening this event.`}
        </p>
      </ConfirmDialog>
    </section>
  );
}

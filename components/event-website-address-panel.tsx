"use client";

import { useState } from "react";
import { Save } from "lucide-react";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { eventSiteAddressInputSchema, eventSiteAddressSchema, EVENT_SITE_ADDRESS_MAX } from "@/modules/events/event-site-address";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import styles from "@/components/event-website-panel.module.css";

/** The event website's own address (#2330). Shown only while the server has a base domain set. */
export function EventWebsiteAddressPanel({ eventId, initialAddress, baseDomain, mainOrigin, canEdit, websiteOn }: {
  eventId: string;
  initialAddress: string;
  baseDomain: string;
  /** The main site's address; an event address has the same scheme and port. */
  mainOrigin: string;
  /** System administrators only. */
  canEdit: boolean;
  websiteOn: boolean;
}) {
  const [saved, setSaved] = useState(initialAddress);
  const [value, setValue] = useState(initialAddress);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const host = saved ? `${saved}.${baseDomain}` : "";
  const { protocol, port } = new URL(mainOrigin);
  const url = `${protocol}//${host}${port ? `:${port}` : ""}`;

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setProblem("");
    setNotice("");
    const parsed = eventSiteAddressInputSchema.safeParse({ address: value });
    if (!parsed.success) {
      setProblem(eventSiteAddressSchema.safeParse(value).error?.issues[0]?.message ?? "Review the address name.");
      return;
    }
    setSaving(true);
    try {
      const response = await submitJson(`/api/events/${eventId}/content/website/address`, parsed.data, { method: "PUT" });
      if (response.unavailable) {
        setProblem(unavailableMessage(response));
        return;
      }
      const result = response.body as { address?: string; message?: string };
      if (!response.ok || result.address === undefined) {
        setProblem(result.message ?? "The address could not be saved.");
        return;
      }
      setSaved(result.address);
      setValue(result.address);
      setNotice("Saved");
    } finally {
      setSaving(false);
    }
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
        </>
      ) : (
        <p className={styles.help}>No address is set.{!canEdit && " A system administrator can set one."}</p>
      )}
      {canEdit && (
        <>
          {notice && <p className="inline-notice" role="status">{notice}</p>}
          <form className="form-stack" onSubmit={save} noValidate>
            <label className={styles.addressField}>
              Address name, before .{baseDomain}
              <input
                {...fieldErrorProps("website-address-error", problem, "website-address-hint")}
                autoCapitalize="none"
                autoComplete="off"
                id="website-address"
                maxLength={EVENT_SITE_ADDRESS_MAX}
                onChange={(event) => { setValue(event.target.value); setProblem(""); setNotice(""); }}
                spellCheck={false}
                value={value}
              />
              <small id="website-address-hint">Lowercase letters, numbers and hyphens. Leave it empty to remove the address.</small>
              <FieldError id="website-address-error">{problem}</FieldError>
            </label>
            <div className={styles.footer}>
              <button className="secondary-button" type="submit" disabled={saving || value === saved}>
                <Save size={16} aria-hidden="true" /> {saving ? "Saving…" : "Save website address"}
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}

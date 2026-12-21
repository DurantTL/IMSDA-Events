"use client";

import { useEffect, useState } from "react";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { eventRoleText } from "@/modules/access/role-descriptions";
import {
  FORM_UPLOAD_ALLOWED_TYPES,
  FORM_UPLOAD_MAX_BYTES,
  FORM_UPLOAD_MAX_FILES_PER_FIELD,
  FORM_UPLOAD_PURPOSES,
  FORM_UPLOAD_ROLE_CHOICES,
} from "@/modules/form-uploads/policy";
import type { RegistrationFormField } from "@/modules/forms/definition";
import { useLoadedBuilder } from "./builder-context";
import styles from "./builder-file-upload.module.css";

/** The patch when a field's type changes to a file upload: it is asked once, never required, and carries nothing else. */
export function fileTypePatch(nextType: RegistrationFormField["type"]): Partial<RegistrationFormField> {
  if (nextType !== "FILE") return {};
  return {
    required: false, scope: "REGISTRATION", options: [], optionSource: undefined, optionLabels: undefined, optionDescriptions: undefined,
    minSelections: undefined, maxSelections: undefined, availabilityMode: undefined, choiceLimits: undefined, placeholder: undefined,
    priceCents: undefined, choicePricesCents: undefined, attendeeTypePricesCents: undefined, creditCentsPerUnit: undefined,
    capUnitsAtAttendeeCount: undefined, latePricing: undefined, pricingWindows: undefined, basePricingLabel: undefined,
    conditional: undefined, conditionalGroup: undefined, optionalWhen: undefined, ageBounds: undefined, autoDate: undefined,
  };
}

type Setting = { fieldKey: string; enabled: boolean; purpose: string; authorizedRoles: string[]; allowedTypes: string[]; maxBytes: number };

const typeNames: Record<string, string> = { "application/pdf": "PDF", "image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WebP" };
const megabyte = 1024 * 1024;

const startingSetting = (fieldKey: string): Setting => ({ fieldKey, enabled: false, purpose: "", authorizedRoles: [], allowedTypes: [...FORM_UPLOAD_ALLOWED_TYPES], maxBytes: FORM_UPLOAD_MAX_BYTES });

/**
 * Whether one file question accepts files, what for, how big and what type, and which roles may open them (#151). Saved on
 * its own, not with the form draft, and off until saved on. The server refuses health purposes and wording.
 */
export function BuilderFileUploadSettings({ field }: { field: RegistrationFormField }) {
  const { eventId, selectedForm, canEdit } = useLoadedBuilder();
  const url = eventId ? `/api/events/${encodeURIComponent(eventId)}/forms/${encodeURIComponent(selectedForm.id)}/upload-settings` : null;
  const [setting, setSetting] = useState<Setting | null>(null);
  const [status, setStatus] = useState<{ text: string; failed: boolean }>({ text: "", failed: false });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty, "The upload settings are not saved. Leave and discard them?");

  useEffect(() => {
    if (!url) return;
    let live = true;
    fetch(url, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("not ok");
        return await response.json() as { settings: Setting[] };
      })
      .then((data) => { if (live) setSetting(data.settings.find((row) => row.fieldKey === field.key) ?? startingSetting(field.key)); })
      .catch(() => { if (live) setStatus({ text: "The upload settings could not be loaded.", failed: true }); });
    return () => { live = false; };
  }, [url, field.key]);

  if (!url) return <p className={styles.note}>Uploads are turned on in each event&apos;s own form.</p>;
  if (!setting) return <p className={status.failed ? "form-error" : styles.note} role="status">{status.text || "Loading upload settings…"}</p>;

  const change = (patch: Partial<Setting>) => { setSetting({ ...setting, ...patch }); setDirty(true); setStatus({ text: "", failed: false }); };
  const toggle = (list: string[], value: string, on: boolean) => on ? [...list, value] : list.filter((entry) => entry !== value);

  async function save() {
    if (!setting) return;
    setSaving(true);
    setStatus({ text: "", failed: false });
    try {
      const response = await fetch(url!, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fieldKey: field.key, fieldLabel: field.label, enabled: setting.enabled, purpose: setting.purpose, retentionRule: "SAME_YEAR", authorizedRoles: setting.authorizedRoles, allowedTypes: setting.allowedTypes, maxBytes: setting.maxBytes }),
      });
      const body = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(response.status === 404 ? "Save the form draft first, then save the upload settings." : body.message ?? "The upload settings could not be saved.");
      setDirty(false);
      setStatus({ text: setting.enabled ? "Saved. This question accepts files." : "Saved. Uploads are off for this question.", failed: false });
    } catch (error) {
      setStatus({ text: error instanceof TypeError ? "Check your connection and try again." : (error as Error).message, failed: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <fieldset className={styles.settings} disabled={!canEdit || saving}>
      <legend>Uploads</legend>
      <p className={styles.note}>Never ask for insurance cards or medical documents. Files are deleted after the year the event ends. These settings have their own Save button.</p>
      <label className={styles.choice}><input type="checkbox" checked={setting.enabled} onChange={(event) => change({ enabled: event.target.checked })} /> Accept files</label>
      <label className={styles.stack}>What the file is for
        <select value={setting.purpose} onChange={(event) => change({ purpose: event.target.value })}>
          <option value="">Choose a purpose</option>
          {Object.entries(FORM_UPLOAD_PURPOSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <fieldset className={styles.group}>
        <legend>Who may open the files</legend>
        <p className={styles.note}>A system administrator always can.</p>
        {FORM_UPLOAD_ROLE_CHOICES.map((role) => (
          <label className={styles.choice} key={role}><input type="checkbox" checked={setting.authorizedRoles.includes(role)} onChange={(event) => change({ authorizedRoles: toggle(setting.authorizedRoles, role, event.target.checked) })} /> {eventRoleText[role].name}</label>
        ))}
      </fieldset>
      <fieldset className={styles.group}>
        <legend>File types</legend>
        {FORM_UPLOAD_ALLOWED_TYPES.map((type) => (
          <label className={styles.choice} key={type}><input type="checkbox" checked={setting.allowedTypes.includes(type)} onChange={(event) => change({ allowedTypes: toggle(setting.allowedTypes, type, event.target.checked) })} /> {typeNames[type]}</label>
        ))}
      </fieldset>
      <label className={styles.stack}>Largest file (MB)
        <input type="number" min={1} max={FORM_UPLOAD_MAX_BYTES / megabyte} step={1} value={Math.round(setting.maxBytes / megabyte) || ""} onChange={(event) => change({ maxBytes: Math.round(Number(event.target.value)) * megabyte })} />
      </label>
      <p className={styles.note}>Each registration can add up to {FORM_UPLOAD_MAX_FILES_PER_FIELD} files.</p>
      <button type="button" className="secondary-button" onClick={save}>{saving ? "Saving…" : "Save upload settings"}</button>
      <p className={status.failed ? "form-error" : styles.note} role="status">{status.text}</p>
    </fieldset>
  );
}

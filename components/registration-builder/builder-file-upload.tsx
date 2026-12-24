"use client";

import { useEffect, useState } from "react";
import { eventRoleText } from "@/modules/access/role-descriptions";
import {
  FORM_UPLOAD_ALLOWED_TYPES,
  FORM_UPLOAD_MAX_BYTES,
  FORM_UPLOAD_MAX_BYTES_PER_REGISTRATION,
  FORM_UPLOAD_MAX_FILES_PER_FIELD,
  FORM_UPLOAD_PURPOSES,
  FORM_UPLOAD_ROLE_CHOICES,
  fileQuestionBlock,
} from "@/modules/form-uploads/policy";
import type { RegistrationFormDefinition, RegistrationFormField } from "@/modules/forms/definition";
import { useLoadedBuilder } from "./builder-context";
import type { UploadSetting } from "./builder-types";
import styles from "./builder-file-upload.module.css";

/** The patch when a field's type changes to a file upload: it is never required and carries nothing else. Who it is asked of stays. */
export function fileTypePatch(nextType: RegistrationFormField["type"]): Partial<RegistrationFormField> {
  if (nextType !== "FILE") return {};
  return {
    required: false, options: [], optionSource: undefined, optionLabels: undefined, optionDescriptions: undefined,
    minSelections: undefined, maxSelections: undefined, availabilityMode: undefined, choiceLimits: undefined, placeholder: undefined,
    priceCents: undefined, choicePricesCents: undefined, attendeeTypePricesCents: undefined, creditCentsPerUnit: undefined,
    capUnitsAtAttendeeCount: undefined, latePricing: undefined, pricingWindows: undefined, basePricingLabel: undefined,
    conditional: undefined, conditionalGroup: undefined, optionalWhen: undefined, ageBounds: undefined, autoDate: undefined,
  };
}

const typeNames: Record<string, string> = { "application/pdf": "PDF", "image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WebP" };
const megabyte = 1024 * 1024;

const startingSetting = (fieldKey: string): UploadSetting => ({ fieldKey, enabled: false, purpose: "", authorizedRoles: [], allowedTypes: [...FORM_UPLOAD_ALLOWED_TYPES], maxBytes: FORM_UPLOAD_MAX_BYTES });

/** The file question with this id in each saved draft or published version, newest first, with its section title. */
function savedCopies(versions: ReadonlyArray<{ status: string; definition: RegistrationFormDefinition }>, fieldId: string) {
  return versions
    .filter((version) => version.status === "DRAFT" || version.status === "PUBLISHED")
    .flatMap((version) => version.definition.sections.flatMap((section) => section.fields
      .filter((entry) => entry.id === fieldId && entry.type === "FILE")
      .map((entry) => ({ field: entry, sectionTitle: section.title }))));
}

/**
 * Whether one file question accepts files, what for, how big and what type, and which roles may open them (#151). Saved on
 * its own, not with the form draft, and off until saved on. It opens once the question is in a saved draft. Unsaved
 * changes are held by the builder (`uploadDrafts`). The server refuses health purposes and wording.
 */
export function BuilderFileUploadSettings({ field }: { field: RegistrationFormField }) {
  const { eventId, selectedForm, canEdit, definition, updateField, uploadDrafts, setUploadDrafts } = useLoadedBuilder();
  const url = eventId ? `/api/events/${encodeURIComponent(eventId)}/forms/${encodeURIComponent(selectedForm.id)}/upload-settings` : null;
  const copies = savedCopies(selectedForm.versions, field.id);
  const saved = copies[0]?.field ?? null;
  const savedKey = saved?.key ?? null;
  const draftKey = `${selectedForm.id}:${field.id}`;
  const [stored, setStored] = useState<UploadSetting | null>(null);
  const [status, setStatus] = useState<{ text: string; failed: boolean }>({ text: "", failed: false });
  const [saving, setSaving] = useState(false);
  // Keeps the box on screen after unticking, so focus stays on it.
  const [showSensitive] = useState(field.sensitive === true);

  useEffect(() => {
    if (!url || !savedKey) return;
    let live = true;
    fetch(url, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("not ok");
        return await response.json() as { settings: UploadSetting[] };
      })
      .then((data) => { if (live) setStored(data.settings.find((row) => row.fieldKey === savedKey) ?? startingSetting(savedKey)); })
      .catch(() => { if (live) setStatus({ text: "The upload settings could not be loaded.", failed: true }); });
    return () => { live = false; };
  }, [url, savedKey]);

  if (!url) return <p className={styles.note}>Uploads are turned on in each event&apos;s own form.</p>;
  const sectionIndex = definition.sections.findIndex((section) => section.fields.some((entry) => entry.id === field.id));
  const section = definition.sections[sectionIndex];
  const blocked = fileQuestionBlock(field, section?.title ?? "");
  const savedBlocked = !blocked && copies.some((copy) => fileQuestionBlock(copy.field, copy.sectionTitle));
  const warnings = (
    <>
      {blocked && <p className="form-error" role="status">{blocked}</p>}
      {savedBlocked && <p className="form-error" role="status">A saved version of this form still blocks uploads. Save the draft, and publish it if the published form is the one blocking.</p>}
      {(showSensitive || field.sensitive === true) && (
        // Unticked means "not set", so the wording default still applies to this question.
        <label className={styles.choice}><input type="checkbox" checked={field.sensitive === true} disabled={!canEdit} onChange={(event) => updateField(sectionIndex, section!.fields.findIndex((entry) => entry.id === field.id), { sensitive: event.target.checked ? true : undefined })} /> Sensitive</label>
      )}
    </>
  );
  const setting = saved ? uploadDrafts[draftKey] ?? stored : startingSetting(field.key);
  if (!setting) return <><p className={status.failed ? "form-error" : styles.note} role="status">{status.text || "Loading upload settings…"}</p>{warnings}</>;

  const change = (patch: Partial<UploadSetting>) => { setUploadDrafts((current) => ({ ...current, [draftKey]: { ...setting, ...patch } })); setStatus({ text: "", failed: false }); };
  const toggle = (list: string[], value: string, on: boolean) => on ? [...list, value] : list.filter((entry) => entry !== value);

  async function save() {
    if (!setting || !saved) return;
    setSaving(true);
    setStatus({ text: "", failed: false });
    try {
      const response = await fetch(url!, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fieldKey: saved.key, fieldLabel: saved.label, enabled: setting.enabled, purpose: setting.purpose, retentionRule: "SAME_YEAR", authorizedRoles: setting.authorizedRoles, allowedTypes: setting.allowedTypes, maxBytes: setting.maxBytes }),
      });
      const body = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(body.message ?? "The upload settings could not be saved.");
      setStored({ ...setting, fieldKey: saved.key });
      setUploadDrafts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== draftKey)));
      setStatus({ text: setting.enabled ? "Saved. This question accepts files." : "Saved. Uploads are off for this question.", failed: false });
    } catch (error) {
      setStatus({ text: error instanceof TypeError ? "Check your connection and try again." : (error as Error).message, failed: true });
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
    {warnings}
    {!saved && <p className={styles.note} role="status">Save the draft first to set up uploads.</p>}
    <fieldset className={styles.settings} disabled={!canEdit || saving || !saved}>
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
        {/* Uncontrolled, so a part-typed "2." is not rewritten; keyed to reload when the stored value arrives. */}
        <input key={saved ? "saved" : "new"} type="number" min={0.1} max={FORM_UPLOAD_MAX_BYTES / megabyte} step="any" defaultValue={Math.round((setting.maxBytes / megabyte) * 100) / 100 || ""} onChange={(event) => change({ maxBytes: Math.round(Number(event.target.value) * megabyte) })} />
      </label>
      <p className={styles.note}>{field.scope === "ATTENDEE" ? "Each person on a registration" : "Each registration"} can have up to {FORM_UPLOAD_MAX_FILES_PER_FIELD} files, and one registration up to {FORM_UPLOAD_MAX_BYTES_PER_REGISTRATION / megabyte} MB in all.</p>
      <button type="button" className="secondary-button" onClick={save}>{saving ? "Saving…" : "Save upload settings"}</button>
      <p className={status.failed ? "form-error" : styles.note} role="status">{status.text || (uploadDrafts[draftKey] ? "Not saved yet." : "")}</p>
    </fieldset>
    </>
  );
}

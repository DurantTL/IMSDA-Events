"use client";

import { useEffect, useState } from "react";
import { useConfirm } from "@/components/use-confirm";
import type { RegistrantUploadField } from "@/modules/form-uploads/registrant";
import styles from "@/components/public-registration-files.module.css";

const typeNames: Record<string, string> = { "application/pdf": "PDF", "image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WebP" };

function sizeLabel(bytes: number) {
  return bytes >= 1024 * 1024 ? `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * The file questions of a registration on its private link (#151): choose a file to add it, or remove one already added.
 * The server decides what is accepted; the checks here only save a wasted upload.
 */
export function PublicRegistrationFiles({ token, initialFields, readOnly = false }: {
  token: string;
  initialFields: RegistrantUploadField[];
  /** The event is archived (#159): the files are listed with nothing to add or remove. */
  readOnly?: boolean;
}) {
  const [fields, setFields] = useState(initialFields);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ entryKey: string; text: string; failed: boolean } | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  // Where focus goes after a change: the first of these ids that is on the page and can take it (#151).
  const [focusIds, setFocusIds] = useState<readonly string[] | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!focusIds) return;
    focusIds.map((id) => document.getElementById(id)).find((element) => element && !element.matches(":disabled"))?.focus();
  }, [focusIds]);
  const base = `/api/public/manage/${encodeURIComponent(token)}/uploads`;

  async function send(entryKey: string, url: string, init: RequestInit, done: string, retryId?: string) {
    setBusy(entryKey);
    setMessage(null);
    setNotice("");
    let failed = false;
    try {
      const response = await fetch(url, init);
      const body = await response.json().catch(() => ({})) as { fields?: RegistrantUploadField[]; message?: string };
      if (!response.ok || !body.fields) throw new Error(body.message ?? "That didn't work. Try again in a moment.");
      setFields(body.fields);
      setMessage({ entryKey, text: done, failed: false });
      // A closed question leaves the list with its last file, so its own status goes with it.
      if (!body.fields.some((field) => field.entryKey === entryKey)) setNotice(done);
    } catch (error) {
      failed = true;
      setMessage({ entryKey, text: error instanceof TypeError ? "Check your connection and try again." : (error as Error).message, failed: true });
    } finally {
      setBusy(null);
      // The control used is disabled while working and may be gone afterwards, which would drop focus to the page.
      setFocusIds([...(failed && retryId ? [retryId] : []), `upload-${entryKey}`, `upload-${entryKey}-status`, "registration-files-title"]);
    }
  }

  async function add(field: RegistrantUploadField, file: File) {
    if (file.size > field.maxBytes) {
      setMessage({ entryKey: field.entryKey, text: `Choose a file no larger than ${sizeLabel(field.maxBytes)}.`, failed: true });
      return;
    }
    const data = new FormData();
    data.set("fieldKey", field.fieldKey);
    if (field.attendeeId) data.set("attendeeId", field.attendeeId);
    data.set("file", file);
    await send(field.entryKey, base, { method: "POST", body: data }, "File added.");
  }

  /** The question, and the person for a per-person one: two people's files often share a name (#2361). */
  const about = (field: RegistrantUploadField) => (field.personName ? `${field.label} for ${field.personName}` : field.label);

  async function remove(field: RegistrantUploadField, id: string, fileName: string) {
    if (!(await confirm({ title: "Remove this file?", body: `${fileName} (${about(field)}) will be deleted from your registration.`, confirmLabel: "Remove file", destructive: true }))) return;
    await send(field.entryKey, `${base}/${encodeURIComponent(id)}`, { method: "DELETE" }, "File removed.", `remove-${id}`);
  }

  return (
    <section className="public-manage-card" aria-labelledby="registration-files-title">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">Files</p>
        <h2 id="registration-files-title" tabIndex={-1}>{fields.some((field) => field.canAdd) ? "Add your files" : "Your files"}</h2>
        {!readOnly && <p>Don&apos;t upload insurance cards or medical documents here.</p>}
      </div>
      <p className={styles.note} role="status">{notice}</p>
      <ul className={styles.fields}>
        {fields.map((field, index) => {
          const inputId = `upload-${field.entryKey}`;
          const full = field.files.length >= field.maxFiles;
          return (
            <li key={field.entryKey} className={styles.field}>
              {(() => {
                const name = <>{field.label}{field.personName && <>: <span translate="no">{field.personName}</span></>}</>;
                return field.canAdd ? <label htmlFor={inputId} className={styles.label}>{name}</label> : <p className={styles.label}>{name}</p>;
              })()}
              {/* A per-person question's help is shown once, above its first person. */}
              {field.helpText && fields.findIndex((other) => other.fieldKey === field.fieldKey) === index && <p className={styles.note}>{field.helpText}</p>}
              {field.files.length > 0 && (
                <ul className={styles.files}>
                  {field.files.map((file) => (
                    <li key={file.id}>
                      <span translate="no">{file.fileName} <small>{sizeLabel(file.byteSize)}</small></span>
                      {!readOnly && <button id={`remove-${file.id}`} type="button" className="secondary-button" disabled={busy !== null} onClick={() => remove(field, file.id, file.fileName)} aria-label={`Remove ${file.fileName}, ${about(field)}`}>Remove</button>}
                    </li>
                  ))}
                </ul>
              )}
              {field.canAdd ? (
                <>
                  <input
                    id={inputId}
                    className={styles.input}
                    type="file"
                    accept={field.allowedTypes.join(",")}
                    disabled={busy !== null || full}
                    aria-describedby={`${inputId}-rules`}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file) void add(field, file);
                    }}
                  />
                  <p className={styles.note} id={`${inputId}-rules`}>
                    {field.allowedTypes.map((type) => typeNames[type] ?? type).join(", ")}, up to {sizeLabel(field.maxBytes)} each. {full ? `You have added ${field.maxFiles}; remove one to add another.` : `Up to ${field.maxFiles} files.`}
                  </p>
                </>
              ) : !readOnly && (
                <p className={styles.note}>You can&apos;t add more files to this question. You can still remove yours.</p>
              )}
              <p id={`${inputId}-status`} tabIndex={-1} className={message?.failed && message.entryKey === field.entryKey ? "form-error" : styles.note} role="status">
                {busy === field.entryKey ? "Working…" : message?.entryKey === field.entryKey ? message.text : ""}
              </p>
            </li>
          );
        })}
      </ul>
      {confirmDialog}
    </section>
  );
}

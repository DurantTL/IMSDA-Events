"use client";

import { useState } from "react";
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
export function PublicRegistrationFiles({ token, initialFields }: { token: string; initialFields: RegistrantUploadField[] }) {
  const [fields, setFields] = useState(initialFields);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ fieldKey: string; text: string; failed: boolean } | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const base = `/api/public/manage/${encodeURIComponent(token)}/uploads`;

  async function send(fieldKey: string, url: string, init: RequestInit, done: string) {
    setBusy(fieldKey);
    setMessage(null);
    try {
      const response = await fetch(url, init);
      const body = await response.json().catch(() => ({})) as { fields?: RegistrantUploadField[]; message?: string };
      if (!response.ok || !body.fields) throw new Error(body.message ?? "That didn't work. Try again in a moment.");
      setFields(body.fields);
      setMessage({ fieldKey, text: done, failed: false });
    } catch (error) {
      setMessage({ fieldKey, text: error instanceof TypeError ? "Check your connection and try again." : (error as Error).message, failed: true });
    } finally {
      setBusy(null);
    }
  }

  async function add(field: RegistrantUploadField, file: File) {
    if (file.size > field.maxBytes) {
      setMessage({ fieldKey: field.fieldKey, text: `Choose a file no larger than ${sizeLabel(field.maxBytes)}.`, failed: true });
      return;
    }
    const data = new FormData();
    data.set("fieldKey", field.fieldKey);
    data.set("file", file);
    await send(field.fieldKey, base, { method: "POST", body: data }, "File added.");
  }

  async function remove(field: RegistrantUploadField, id: string, fileName: string) {
    if (!(await confirm({ title: "Remove this file?", body: `${fileName} will be deleted from your registration.`, confirmLabel: "Remove file", destructive: true }))) return;
    await send(field.fieldKey, `${base}/${encodeURIComponent(id)}`, { method: "DELETE" }, "File removed.");
  }

  return (
    <section className="public-manage-card" aria-labelledby="registration-files-title">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">Files</p>
        <h2 id="registration-files-title">Add your files</h2>
        <p>Don&apos;t upload insurance cards or medical documents here.</p>
      </div>
      <ul className={styles.fields}>
        {fields.map((field) => {
          const inputId = `upload-${field.fieldKey}`;
          const full = field.files.length >= field.maxFiles;
          return (
            <li key={field.fieldKey} className={styles.field}>
              <label htmlFor={inputId} className={styles.label}>{field.label}</label>
              {field.helpText && <p className={styles.note}>{field.helpText}</p>}
              {field.files.length > 0 && (
                <ul className={styles.files}>
                  {field.files.map((file) => (
                    <li key={file.id}>
                      <span translate="no">{file.fileName} <small>{sizeLabel(file.byteSize)}</small></span>
                      <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => remove(field, file.id, file.fileName)} aria-label={`Remove ${file.fileName}`}>Remove</button>
                    </li>
                  ))}
                </ul>
              )}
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
              <p className={message?.failed && message.fieldKey === field.fieldKey ? "form-error" : styles.note} role="status">
                {busy === field.fieldKey ? "Working…" : message?.fieldKey === field.fieldKey ? message.text : ""}
              </p>
            </li>
          );
        })}
      </ul>
      {confirmDialog}
    </section>
  );
}

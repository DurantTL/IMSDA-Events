"use client";

import { useEffect, useState } from "react";
import { useUi } from "@/components/i18n/shared-words";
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
  const { w, lang } = useUi();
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
      if (!response.ok || !body.fields) throw new Error(body.message ?? w("That didn't work. Try again in a moment."));
      setFields(body.fields);
      setMessage({ entryKey, text: done, failed: false });
      // A closed question leaves the list with its last file, so its own status goes with it.
      if (!body.fields.some((field) => field.entryKey === entryKey)) setNotice(done);
    } catch (error) {
      failed = true;
      setMessage({ entryKey, text: error instanceof TypeError ? w("Check your connection and try again.") : (error as Error).message, failed: true });
    } finally {
      setBusy(null);
      // The control used is disabled while working and may be gone afterwards, which would drop focus to the page.
      setFocusIds([...(failed && retryId ? [retryId] : []), `upload-${entryKey}`, `upload-${entryKey}-status`, "registration-files-title"]);
    }
  }

  async function add(field: RegistrantUploadField, file: File) {
    if (file.size > field.maxBytes) {
      setMessage({ entryKey: field.entryKey, text: w("Choose a file no larger than {size}.", { size: sizeLabel(field.maxBytes) }), failed: true });
      return;
    }
    const data = new FormData();
    data.set("fieldKey", field.fieldKey);
    if (field.attendeeId) data.set("attendeeId", field.attendeeId);
    data.set("file", file);
    await send(field.entryKey, base, { method: "POST", body: data }, w("File added."));
  }

  /** The question, and the person for a per-person one: two people's files often share a name (#2361). */
  const about = (field: RegistrantUploadField) => (field.personName ? w("{label} for {name}", { label: field.label, name: field.personName }) : field.label);

  async function remove(field: RegistrantUploadField, id: string, fileName: string) {
    if (!(await confirm({ title: w("Remove this file?"), body: w("{file} ({about}) will be deleted from your registration.", { file: fileName, about: about(field) }), confirmLabel: w("Remove file"), destructive: true }))) return;
    await send(field.entryKey, `${base}/${encodeURIComponent(id)}`, { method: "DELETE" }, w("File removed."), `remove-${id}`);
  }

  return (
    <section className="public-manage-card" aria-labelledby="registration-files-title">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">{w("Files")}</p>
        <h2 id="registration-files-title" tabIndex={-1}>{w(fields.some((field) => field.canAdd) ? "Add your files" : "Your files")}</h2>
        {!readOnly && <p lang={lang()}>Don&apos;t upload insurance cards or medical documents here.</p>}
      </div>
      <p className={styles.note} role="status">{notice}</p>
      <ul className={styles.fields}>
        {fields.map((field, index) => {
          const inputId = `upload-${field.entryKey}`;
          const full = field.files.length >= field.maxFiles;
          return (
            <li key={field.entryKey} className={styles.field}>
              {(() => {
                const name = <><span lang={lang()}>{field.label}</span>{field.personName && <>: <span translate="no">{field.personName}</span></>}</>;
                return field.canAdd ? <label htmlFor={inputId} className={styles.label}>{name}</label> : <p className={styles.label}>{name}</p>;
              })()}
              {/* A per-person question's help is shown once, above its first person. */}
              {field.helpText && fields.findIndex((other) => other.fieldKey === field.fieldKey) === index && <p className={styles.note} lang={lang()}>{field.helpText}</p>}
              {field.files.length > 0 && (
                <ul className={styles.files}>
                  {field.files.map((file) => (
                    <li key={file.id}>
                      <span translate="no">{file.fileName} <small>{sizeLabel(file.byteSize)}</small></span>
                      {!readOnly && <button id={`remove-${file.id}`} type="button" className="secondary-button" disabled={busy !== null} onClick={() => remove(field, file.id, file.fileName)} aria-label={w("Remove {name}, {about}", { name: file.fileName, about: about(field) })}>{w("Remove")}</button>}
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
                    {w("{types}, up to {size} each.", { types: field.allowedTypes.map((type) => typeNames[type] ?? type).join(", "), size: sizeLabel(field.maxBytes) })} {full ? w("You have added {count}; remove one to add another.", { count: field.maxFiles }) : w("Up to {count} files.", { count: field.maxFiles })}
                  </p>
                </>
              ) : !readOnly && (
                <p className={styles.note}>{w("You can't add more files to this question. You can still remove yours.")}</p>
              )}
              <p id={`${inputId}-status`} tabIndex={-1} className={message?.failed && message.entryKey === field.entryKey ? "form-error" : styles.note} role="status">
                {busy === field.entryKey ? w("Working…") : message?.entryKey === field.entryKey ? <span lang={lang(message.text)}>{w(message.text)}</span> : ""}
              </p>
            </li>
          );
        })}
      </ul>
      {confirmDialog}
    </section>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Download, Trash2, Upload } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ExportLink } from "@/components/export-link";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, restoreFocusAfterSave } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { friendlyRequestError } from "@/lib/friendly-request-error";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  CLUB_DOCUMENT_ACCEPT,
  CLUB_DOCUMENT_MAX_BYTES,
  CLUB_DOCUMENT_MAX_LABEL,
  CLUB_DOCUMENT_TYPE_LABEL,
  CLUB_DOCUMENTS_WARNING,
  clubDocumentFileMessages,
} from "@/modules/club-documents/domain";
import styles from "./club-documents.module.css";

/**
 * The club documents page (#1708): upload a file, download it, delete it. What a file is (its type) and how big it can be
 * are checked again on the server; the routes check the role and the feature on every request and record each change.
 */

export type ClubDocumentCard = { id: string; displayName: string; typeLabel: string; sizeLabel: string; addedLabel: string };

/** Codes that are about the chosen file itself, so they show on the file field rather than in the form message. */
const FILE_PROBLEM_CODES = ["FILE_REQUIRED", "FILE_EMPTY", "FILE_TOO_LARGE", "FILE_TYPE_NOT_ALLOWED", "FILE_REJECTED"];

class RequestError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
  }
}

async function readError(response: Response, fallback: string) {
  const result = await response.json().catch(() => ({})) as { message?: string; error?: string };
  return new RequestError(result.message ?? fallback, result.error);
}

function DocumentItem({ base, document, onDeleted }: { base: string; document: ClubDocumentCard; onDeleted: (name: string) => void }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const url = `${base}/${encodeURIComponent(document.id)}`;
  async function remove() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, { method: "DELETE" });
      if (!response.ok) throw await readError(response, "That file could not be deleted.");
      setConfirming(false);
      onDeleted(document.displayName);
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(friendlyRequestError(caught, "That file could not be deleted.")));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className={styles.card}>
      <h4 className={styles.cardTitle}>{document.displayName}</h4>
      <p className={styles.meta}>{`${document.typeLabel}, ${document.sizeLabel}. Added ${document.addedLabel}.`}</p>
      <div className={styles.actions}>
        <ExportLink className="secondary-button" href={url}>
          <Download aria-hidden="true" size={16} /> Download<span className="sr-only">{` ${document.displayName}`}</span>
        </ExportLink>
        <button className="secondary-button" disabled={busy} onClick={() => { setError(""); setConfirming(true); }} type="button">
          <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` ${document.displayName}`}</span>
        </button>
      </div>
      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel="Delete file"
        destructive
        error={error}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void remove()}
        open={confirming}
        title={`Delete ${document.displayName}?`}
      >
        <p>The file is deleted for good and can&apos;t be brought back. The deletion is recorded.</p>
      </ConfirmDialog>
    </li>
  );
}

export function ClubDocuments({ organizationId, documents, usageLabel, full }: { organizationId: string; documents: ClubDocumentCard[]; usageLabel: string; full: boolean }) {
  const router = useRouter();
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/documents`;
  const inputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const addHeadingRef = useRef<HTMLHeadingElement>(null);
  const uploadedRef = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  useUnsavedChangesGuard(file !== null, "You chose a file but haven't uploaded it. Leave this page and discard it?");

  // The form goes away when the upload fills the club, so focus moves to the section heading, which says why.
  useEffect(() => {
    if (full && uploadedRef.current) {
      uploadedRef.current = false;
      addHeadingRef.current?.focus();
    }
  }, [full]);

  function pick(next: File | null) {
    setFile(next);
    setFileError("");
    setError("");
    setMessage("");
    clearSummaryField("club-document-file");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    clearSummary();
    const problem = !file ? clubDocumentFileMessages.FILE_REQUIRED
      : file.size === 0 ? clubDocumentFileMessages.FILE_EMPTY
        : file.size > CLUB_DOCUMENT_MAX_BYTES ? clubDocumentFileMessages.FILE_TOO_LARGE
          : "";
    if (problem || !file) {
      setFileError(problem);
      showSummary([{ targetId: "club-document-file", message: summaryMessage("File", problem) }]);
      return;
    }
    setBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch(base, { method: "POST", body });
      if (!response.ok) throw await readError(response, "That file could not be saved.");
      setMessage(`Saved. ${file.name} was added to your club's documents.`);
      uploadedRef.current = true;
      setFile(null);
      if (inputRef.current) inputRef.current.value = "";
      router.refresh();
    } catch (caught) {
      if (caught instanceof RequestError && caught.code && FILE_PROBLEM_CODES.includes(caught.code)) {
        setFileError(caught.message);
        showSummary([{ targetId: "club-document-file", message: summaryMessage("File", caught.message) }]);
      } else {
        setError(notSavedMessage(friendlyRequestError(caught, "That file could not be saved.")));
      }
    } finally {
      setBusy(false);
      restoreFocusAfterSave("club-document-upload");
    }
  }

  function deleted(name: string) {
    setError("");
    setMessage(`Deleted ${name}.`);
    // The card is gone after the refresh, so focus moves to the list heading, which says what is left.
    window.setTimeout(() => headingRef.current?.focus(), 150);
  }

  return (
    <>
      <section aria-labelledby="club-documents-add-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="club-documents-add-heading" ref={addHeadingRef} tabIndex={-1}>Upload a file</h3>
        <p className="inline-notice warning">{CLUB_DOCUMENTS_WARNING}</p>
        {full ? <p className="inline-notice error">Your club is at its limit. Delete a file you no longer need before adding another.</p> : (
          <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
            {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
            <div className={styles.field}>
              <label htmlFor="club-document-file">File</label>
              <input accept={CLUB_DOCUMENT_ACCEPT} id="club-document-file" {...fieldErrorProps("club-document-file-error", fileError, "club-document-file-help")} disabled={busy} onChange={(event) => pick(event.target.files?.[0] ?? null)} ref={inputRef} type="file" />
              <p className={styles.help} id="club-document-file-help">{`${CLUB_DOCUMENT_TYPE_LABEL}, up to ${CLUB_DOCUMENT_MAX_LABEL}.`}</p>
              <FieldError id="club-document-file-error">{fileError}</FieldError>
            </div>
            <div><SubmitButton id="club-document-upload" icon={<Upload aria-hidden="true" size={16} />} label="Upload file" submitting={busy} submittingLabel="Uploading…" /></div>
            <FormMessage alwaysMounted className={styles.message} message={error || message} tone={error ? "error" : "success"} />
          </form>
        )}
        {full && message ? <FormMessage className={styles.message} message={message} tone="success" /> : null}
      </section>
      <section aria-labelledby="club-documents-list-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="club-documents-list-heading" ref={headingRef} tabIndex={-1}>{`Your documents (${documents.length})`}</h3>
        <p className={styles.usage}>{usageLabel}</p>
        {documents.length === 0
          ? <p className="inline-notice">No documents yet. Upload your first file above.</p>
          : <ul className={styles.list}>{documents.map((document) => <DocumentItem base={base} document={document} key={document.id} onDeleted={deleted} />)}</ul>}
      </section>
    </>
  );
}

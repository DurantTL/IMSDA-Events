"use client";

import { useState } from "react";
import { FieldError } from "@/components/field-error";
import { CLUB_FORM_FILES_PER_QUESTION, CLUB_FORM_FILE_MAX_BYTES } from "@/modules/club-forms/file-rules";
import { FORM_UPLOAD_ALLOWED_TYPES, isFormUploadType } from "@/modules/form-uploads/policy";
import type { RegistrationFormField } from "@/modules/forms/definition";
import styles from "@/components/club-form-files.module.css";

export type SavedClubFormFile = { id: string; fieldKey: string; fileName: string; byteSize: number };

export const fileSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`);

/**
 * One File upload question (#2361) while filling in a club form: the files already saved on the draft and the ones
 * chosen now. Nothing is sent until the form is saved or submitted; the server checks every file again.
 */
export function ClubFormFileQuestion({ field, saved, chosen, onChoose, onRemoveSaved, lang }: {
  field: RegistrationFormField;
  saved: SavedClubFormFile[];
  chosen: File[];
  onChoose: (files: File[]) => void;
  onRemoveSaved: (id: string) => void;
  lang?: string;
}) {
  const [problem, setProblem] = useState("");
  const inputId = `club-form-${field.id}`;
  const count = saved.length + chosen.length;

  function add(list: FileList | null) {
    const picked = [...(list ?? [])];
    if (picked.some((file) => file.size === 0 || file.size > CLUB_FORM_FILE_MAX_BYTES)) return setProblem("Each file can be up to 10 MB and can't be empty.");
    if (picked.some((file) => file.type && !isFormUploadType(file.type))) return setProblem("Choose a PDF, PNG, JPEG or WebP file.");
    if (count + picked.length > CLUB_FORM_FILES_PER_QUESTION) return setProblem(`You can add up to ${CLUB_FORM_FILES_PER_QUESTION} files to one question.`);
    setProblem("");
    onChoose([...chosen, ...picked]);
  }

  return (
    <fieldset className={`club-form-field-wide ${styles.question}`}>
      <legend lang={lang}>{field.label}</legend>
      {field.helpText ? <small className={`field-help ${styles.help}`} lang={lang}>{field.helpText}</small> : null}
      <small className={`field-help ${styles.help}`} id={`${inputId}-rules`}>
        Optional. PDF, PNG, JPEG or WebP, up to 10 MB each, {CLUB_FORM_FILES_PER_QUESTION} at most. No medical or insurance documents. Files are sent when you save or submit; if you leave the page first, choose them again.
      </small>
      {count > 0 && (
        <ul className={styles.list}>
          {saved.map((file) => (
            <li key={file.id}>
              <span className={styles.name} translate="no">{file.fileName} ({fileSize(file.byteSize)})</span>
              <button aria-label={`Remove ${file.fileName}`} className="text-button" onClick={() => onRemoveSaved(file.id)} type="button">Remove</button>
            </li>
          ))}
          {chosen.map((file, index) => (
            <li key={`${file.name}-${index}`}>
              <span className={styles.name} translate="no">{file.name} ({fileSize(file.size)})</span>
              <button aria-label={`Remove ${file.name}`} className="text-button" onClick={() => onChoose(chosen.filter((_, at) => at !== index))} type="button">Remove</button>
            </li>
          ))}
        </ul>
      )}
      {count < CLUB_FORM_FILES_PER_QUESTION && (
        <input
          accept={FORM_UPLOAD_ALLOWED_TYPES.join(",")}
          aria-describedby={`${inputId}-rules`}
          aria-label={`Add a file: ${field.label}`}
          id={inputId}
          multiple
          onChange={(event) => { add(event.target.files); event.target.value = ""; }}
          type="file"
        />
      )}
      <FieldError id={`${inputId}-problem`}>{problem}</FieldError>
    </fieldset>
  );
}

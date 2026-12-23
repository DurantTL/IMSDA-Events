/**
 * Optional club documents (#1708), pure. A club switches documents on in Club settings (feature `club-documents`, off by
 * default); the club's director and deputy then upload, download and delete the club's own paperwork (bylaws, budgets,
 * plans). The file rules are the form uploads' own (#151): the same allowed types, the same per-file size limit, read from
 * the file's bytes. On top of them each club has a total size and a file-count limit.
 *
 * A file is kept until the club deletes it: nothing here expires. These are not for health or children's records; the
 * page says so, and no health purpose is offered.
 */

import { FORM_UPLOAD_ALLOWED_TYPES, FORM_UPLOAD_MAX_BYTES } from "@/modules/form-uploads/policy";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_DOCUMENTS_FEATURE_KEY = "club-documents" as const;
export const CLUB_DOCUMENTS_PATH = "documents";
/** The partition under the shared asset storage root; the file names inside it are generated. */
export const CLUB_DOCUMENTS_PARTITION = "club-documents";

/** One file: the same limit as a form upload. */
export const CLUB_DOCUMENT_MAX_BYTES = FORM_UPLOAD_MAX_BYTES;
export const CLUB_DOCUMENT_MAX_LABEL = "10 MB";
/** Everything a club keeps, added together. */
export const CLUB_DOCUMENTS_TOTAL_MAX_BYTES = 100 * 1024 * 1024;
export const CLUB_DOCUMENTS_TOTAL_MAX_LABEL = "100 MB";
export const CLUB_DOCUMENTS_PER_CLUB_MAX = 100;
/** Room for the multipart boundary and part headers around one file at the size limit. */
export const CLUB_DOCUMENT_BODY_OVERHEAD_BYTES = 64 * 1024;
/** For the file picker. The server checks the real type from the bytes; this only narrows what the picker offers. */
export const CLUB_DOCUMENT_ACCEPT = FORM_UPLOAD_ALLOWED_TYPES.join(",");
export const CLUB_DOCUMENT_TYPE_LABEL = "PDF, PNG, JPEG or WebP";

/** Shown on the page and in the feature's description. */
export const CLUB_DOCUMENTS_WARNING = "Don't upload medical or children's records here (health forms, insurance cards, immunization records, or a child's personal records). Use the club's Health and Forms pages for those.";

export type ClubDocumentFileCode = "FILE_REQUIRED" | "FILE_EMPTY" | "FILE_TOO_LARGE" | "FILE_TYPE_NOT_ALLOWED";

export const clubDocumentFileMessages: Record<ClubDocumentFileCode, string> = {
  FILE_REQUIRED: "Choose a file to upload.",
  FILE_EMPTY: "That file is empty. Choose the file again.",
  FILE_TOO_LARGE: `That file is too large. Each file can be up to ${CLUB_DOCUMENT_MAX_LABEL}.`,
  FILE_TYPE_NOT_ALLOWED: `That file type isn't allowed. Choose a ${CLUB_DOCUMENT_TYPE_LABEL} file.`,
};

/** Who may use documents: the club's director and deputy, the same people who edit the club profile. */
export function canManageClubDocuments(capabilities: Pick<ClubCapabilities, "editProfile">): boolean {
  return capabilities.editProfile;
}

/** Whether `incomingBytes` more would take the club past its total. */
export function exceedsClubDocumentsTotal(usedBytes: number, incomingBytes: number): boolean {
  return usedBytes + incomingBytes > CLUB_DOCUMENTS_TOTAL_MAX_BYTES;
}

/** "2.4 MB", "310 KB", "12 bytes": for a size line. */
export function formatDocumentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(Math.round((bytes / (1024 * 1024)) * 10) / 10).toString()} MB`;
}

export const documentTypeLabels: Record<string, string> = {
  "application/pdf": "PDF",
  "image/png": "PNG image",
  "image/jpeg": "JPEG image",
  "image/webp": "WebP image",
};

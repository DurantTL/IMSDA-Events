import "server-only";

import { readFormDataStreamingWithLimit } from "@/modules/access/request-body-limits";
import { ClubFormError } from "@/modules/club-forms/errors";
import { CLUB_FORM_FILES_BODY_OVERHEAD_BYTES, CLUB_FORM_FILES_PER_SAVE_MAX_BYTES } from "@/modules/club-forms/file-rules";
import type { ClubFormFileInput } from "@/modules/club-forms/files";

/**
 * A save or submit that carries files (#2361) is one multipart request: `payload` holds the JSON the route otherwise
 * takes, and each `file:<question key>` part is one file. So the files are only ever stored with the form itself.
 */
const MAX_BYTES = CLUB_FORM_FILES_PER_SAVE_MAX_BYTES + CLUB_FORM_FILES_BODY_OVERHEAD_BYTES;

export const isMultipart = (request: Request) => (request.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");

function tooLarge() {
  return new ClubFormError("REQUEST_TOO_LARGE", "These files are too large to send together (30 MB at most). Add fewer at a time or use smaller files.");
}

export async function readClubFormFilesRequest(request: Request): Promise<{ payload: unknown; files: ClubFormFileInput[] }> {
  const unreadable = () => new ClubFormError("VALIDATION_FAILED", "The upload could not be read. Try again.");
  let form: FormData | null;
  try {
    form = await readFormDataStreamingWithLimit(request, MAX_BYTES);
  } catch {
    throw unreadable();
  }
  if (!form) throw tooLarge();
  const text = String(form.get("payload") ?? "");
  if (Buffer.byteLength(text, "utf8") > CLUB_FORM_FILES_BODY_OVERHEAD_BYTES) throw tooLarge();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw unreadable();
  }
  const files: ClubFormFileInput[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith("file:") || !(value instanceof File)) continue;
    files.push({ fieldKey: name.slice(5), bytes: new Uint8Array(await value.arrayBuffer()), claimedType: value.type, fileName: value.name });
    if (files.length > 30) throw tooLarge();
  }
  return { payload, files };
}

import "server-only";

import { readFormDataWithLimit } from "@/modules/access/request-body-limits";
import { eventPhotoUploadFieldsSchema } from "@/modules/event-photos/domain";
import { MAX_EVENT_PHOTO_BYTES } from "@/modules/event-photos/processing";
import { photoJson } from "@/modules/event-photos/route-support";

const MAX_BODY_BYTES = MAX_EVENT_PHOTO_BYTES + 64 * 1024;

/** Reads one photo and its choices from a multipart request, refusing an unstated or oversized body before reading it. */
export async function readEventPhotoUpload(request: Request) {
  const declared = request.headers.get("content-length");
  if (declared === null || !/^\d+$/.test(declared)) {
    return { response: photoJson({ error: "LENGTH_REQUIRED", message: "The upload must state its size." }, { status: 411 }) };
  }
  const tooLarge = () => photoJson({ error: "TOO_LARGE", message: "Photos must be 10 MB or smaller." }, { status: 413 });
  if (Number(declared) > MAX_BODY_BYTES) return { response: tooLarge() };
  const form = await readFormDataWithLimit(request, MAX_BODY_BYTES);
  if (!form) return { response: tooLarge() };
  const file = form.get("file");
  if (!(file instanceof File)) {
    return { response: photoJson({ error: "FILE_REQUIRED", message: "Choose a photo to share." }, { status: 400 }) };
  }
  const fields = eventPhotoUploadFieldsSchema.parse(Object.fromEntries(
    [...form.entries()].filter(([key, value]) => key !== "file" && typeof value === "string"),
  ));
  return { fields, bytes: new Uint8Array(await file.arrayBuffer()) };
}

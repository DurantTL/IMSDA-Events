import "server-only";

import { readFormDataWithLimit } from "@/modules/access/request-body-limits";
import { MAX_PROFILE_PHOTO_BYTES, ProfilePhotoError } from "@/modules/profile-photos/processing";
import { MemberPhotoError } from "@/modules/profile-photos/member-photos";
import { logError } from "@/lib/logger";

const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const MAX_UPLOAD_BODY_BYTES = MAX_PROFILE_PHOTO_BYTES + MULTIPART_OVERHEAD_BYTES;

/**
 * Reads one uploaded photo from a multipart request, refusing a body that does not state its size or is over the limit
 * before it is read (#1640). Returns the form data, or a ready-made error response.
 */
export async function readPhotoForm(request: Request): Promise<{ form: FormData; bytes: Uint8Array } | { response: Response }> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength === null || !/^\d+$/.test(declaredLength)) {
    return { response: Response.json({ error: "LENGTH_REQUIRED", message: "The upload must state its size." }, { status: 411 }) };
  }
  const tooLarge = () => Response.json({ error: "PHOTO_TOO_LARGE", message: "Photos must be 5 MB or smaller." }, { status: 413 });
  if (Number(declaredLength) > MAX_UPLOAD_BODY_BYTES) return { response: tooLarge() };
  const form = await readFormDataWithLimit(request, MAX_UPLOAD_BODY_BYTES);
  if (!form) return { response: tooLarge() };
  const file = form.get("file");
  if (!(file instanceof File)) {
    return { response: Response.json({ error: "FILE_REQUIRED", message: "Choose a photo to upload." }, { status: 400 }) };
  }
  return { form, bytes: new Uint8Array(await file.arrayBuffer()) };
}

/** One answer for every photo error, so the routes stay short. */
export function photoErrorResponse(error: unknown, action: string) {
  if (error instanceof ProfilePhotoError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.code === "TOO_LARGE" ? 413 : 422 });
  }
  if (error instanceof MemberPhotoError) {
    const status = error.code === "NOT_FOUND" ? 404 : 403;
    return Response.json({ error: error.code, message: error.message }, { status });
  }
  logError(`${action} failed.`, error);
  return Response.json({ error: "PHOTO_FAILED", message: "The photo could not be saved. Please try again." }, { status: 500 });
}

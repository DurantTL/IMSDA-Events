import "server-only";

import { ALLOWED_ASSET_TYPES, bytesMatchType, isAllowedAssetType, type AllowedAssetType } from "@/modules/events/asset-storage";
import { FormUploadError, isFormUploadType } from "@/modules/form-uploads/policy";

/** The verified type of the bytes, or why the file is refused. A claimed type that disagrees with the bytes is refused. */
export function verifyFormUploadBytes(
  bytes: Uint8Array,
  claimedType: string,
  rules: { allowedTypes: readonly string[]; maxBytes: number },
): AllowedAssetType {
  if (bytes.byteLength === 0) throw new FormUploadError("FILE_EMPTY");
  if (bytes.byteLength > rules.maxBytes) throw new FormUploadError("FILE_TOO_LARGE");
  const claimed = claimedType.trim().toLowerCase();
  const aliases: Record<string, string> = { "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "application/x-pdf": "application/pdf" };
  const normalized = aliases[claimed] ?? claimed;
  if (normalized && normalized !== "application/octet-stream" && !isAllowedAssetType(normalized)) throw new FormUploadError("FILE_TYPE_NOT_ALLOWED");
  const actual = (Object.keys(ALLOWED_ASSET_TYPES) as AllowedAssetType[]).find((type) => bytesMatchType(bytes, type));
  if (!actual || !isFormUploadType(actual) || !rules.allowedTypes.includes(actual)) throw new FormUploadError("FILE_TYPE_NOT_ALLOWED");
  if (isAllowedAssetType(normalized) && normalized !== actual) throw new FormUploadError("FILE_TYPE_NOT_ALLOWED");
  return actual;
}

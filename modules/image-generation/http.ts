import "server-only";

import { AccessDeniedError } from "@/modules/access/authorization";
import { logError } from "@/lib/logger";
import { HeaderImageError } from "@/modules/image-generation/header-images";

const STATUS = { NOT_CONFIGURED: 409, INVALID_REQUEST: 400, CAP_REACHED: 429, GENERATION_FAILED: 502, INVALID_IMAGE: 400 } as const;

/** Plain-words answers for the generator routes. A provider's own text, the prompt and the key are never echoed. */
export function headerImageApiError(error: unknown, operation: string) {
  if (error instanceof HeaderImageError) {
    return Response.json({ error: error.code, message: error.message }, { status: STATUS[error.code] });
  }
  if (error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status });
  }
  logError(`${operation} failed`, error);
  return Response.json({ error: "HEADER_IMAGE_FAILED", message: `${operation} could not be completed.` }, { status: 500 });
}

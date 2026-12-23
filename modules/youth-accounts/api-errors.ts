import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { YouthAccountError } from "@/modules/youth-accounts/errors";

const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export function youthJson(body: unknown, init: ResponseInit = {}) {
  return Response.json(body, { ...init, headers: { ...headers, ...init.headers } });
}

export function youthApiError(error: unknown, action: string) {
  if (error instanceof YouthAccountError) return youthJson({ error: error.code, message: error.message }, { status: error.status });
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return youthJson({ error: "INVALID_REQUEST", message: "Check what you entered and try again." }, { status: 400 });
  }
  logError(`${action} failed`, error);
  return youthJson({ error: "YOUTH_ACCOUNT_FAILED", message: "That didn't work. Try again in a moment." }, { status: 500 });
}

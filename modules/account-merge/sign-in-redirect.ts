import "server-only";

import { permanentRedirect } from "next/navigation";
import { STAFF_INTENT_PARAM } from "@/modules/access/login-routing";

export const UNIFIED_SIGN_IN_PATH = "/sign-in";

/**
 * `/sign-in` with the old page's query string carried over (`next`, `error`).
 * Only single string values are carried; a repeated parameter is dropped, as the
 * old pages already do. Pure, so it is tested without a request.
 */
export function unifiedSignInPathFor(params: Record<string, string | string[] | undefined>): string {
  const query = new URLSearchParams();
  for (const key of ["next", "error"] as const) {
    const value = params[key];
    if (typeof value === "string" && value) query.set(key, value);
  }
  // Staff intent (#1637) is a bare flag: only "1" is carried, and it is never a return target.
  if (params[STAFF_INTENT_PARAM] === "1") query.set(STAFF_INTENT_PARAM, "1");
  const text = query.toString();
  return text ? `${UNIFIED_SIGN_IN_PATH}?${text}` : UNIFIED_SIGN_IN_PATH;
}

/**
 * For `/login` and `/account/sign-in` (#554, ADR 0013, slice (e)): old bookmarks and
 * return URLs go to `/sign-in` (a permanent redirect) with `next`, `error` and the
 * staff-intent flag carried over.
 */
export function permanentRedirectToSignIn(params: Record<string, string | string[] | undefined>): never {
  permanentRedirect(unifiedSignInPathFor(params));
}

/** The pages that have message files (#2057). `proxy.ts` marks these requests so `<html lang>` can match them. */
export const translatedPaths = [
  "/sign-in",
  "/account",
  "/account/sign-up",
  "/account/forgot-password",
  "/account/verify-email",
  "/account/sign-in/code",
];

/** The request header `proxy.ts` sets on a translated page's request (a client-supplied value is removed). */
export const TRANSLATED_PAGE_HEADER = "x-translated-page";

export function isTranslatedPath(pathname: string) {
  return translatedPaths.includes(pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname);
}

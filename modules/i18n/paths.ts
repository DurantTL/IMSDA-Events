/** The pages that have message files (#2057). `proxy.ts` marks these requests so `<html lang>` can match them. */
export const translatedPaths = [
  "/sign-in",
  "/account",
  "/account/sign-up",
  "/account/forgot-password",
  "/account/verify-email",
  "/account/sign-in/code",
  "/account/registrations",
  "/account/profile",
  "/manage/[token]",
  "/events/[eventSlug]",
];

/** The request header `proxy.ts` sets on a translated page's request (a client-supplied value is removed). */
export const TRANSLATED_PAGE_HEADER = "x-translated-page";

/** A `[part]` in a listed path stands for one segment of the address. */
export function isTranslatedPath(pathname: string) {
  const segments = (pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname).split("/");
  return translatedPaths.some((path) => {
    const pattern = path.split("/");
    return pattern.length === segments.length && pattern.every((part, index) => (part.startsWith("[") ? segments[index] !== "" : part === segments[index]));
  });
}

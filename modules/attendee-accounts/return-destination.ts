import { safeReturnTo } from "@/lib/return-to";

export const ATTENDEE_SIGN_IN_PATH = "/sign-in";
export const TWO_STEP_PATH = "/account/two-step";
/** The lost-device recovery page (#221), reached from the two-step page and from account settings. */
export const TWO_STEP_RECOVERY_PATH = "/account/two-step/recover";
/** The emailed sign-in code page (#1410): step 2 of 2 for a club-role account without two-step sign-in. */
export const SIGN_IN_CODE_PATH = "/account/sign-in/code";
/** Short-lived cookie carrying the destination across the Google round trip. */
export const ATTENDEE_OAUTH_NEXT_COOKIE_NAME = "imsda_attendee_oauth_next";

/** Sign-in and recovery screens are never a place to return to. */
const NON_RETURNABLE_PATHS = [
  ATTENDEE_SIGN_IN_PATH,
  "/account/sign-in",
  "/login",
  "/account/sign-up",
  "/account/forgot-password",
  TWO_STEP_PATH,
  TWO_STEP_RECOVERY_PATH,
  SIGN_IN_CODE_PATH,
  "/profile/sign-in",
] as const;

/**
 * A destination that may be carried through attendee sign-in and the second
 * step (#568): a `safeReturnTo` path inside the signed-in account area, the
 * profile page, or one information form's fill page (#1150), never one of the sign-in screens themselves. Anything else
 * (an off-site URL, an API route, another workspace) yields `fallback`.
 */
export function attendeeReturnDestination(value: string | null | undefined, fallback: string): string {
  const safe = safeReturnTo(value, "");
  if (!safe) return fallback;
  const rawPath = safe.split(/[?#]/, 1)[0];
  // Dot segments (plain or percent-encoded) could climb out of /account once a
  // browser resolves them, so a path that contains one is refused outright.
  if (rawPath.split("/").some((segment) => /^(\.|%2e){1,2}$/i.test(segment))) return fallback;
  let resolved: URL;
  try {
    resolved = new URL(safe, "http://x");
  } catch {
    return fallback;
  }
  if (resolved.origin !== "http://x" || resolved.pathname !== rawPath) return fallback;
  const pathname = resolved.pathname.replace(/\/+$/, "").toLowerCase();
  if ((NON_RETURNABLE_PATHS as readonly string[]).includes(pathname)) return fallback;
  const inAccount = pathname === "/account" || pathname.startsWith("/account/");
  const inProfile = pathname === "/profile" || pathname.startsWith("/profile/");
  // Information form fill pages (#1150): a signed-in-only form sends people through sign-in and back to itself.
  const inInformationForm = /^\/forms\/[a-z0-9-]+$/.test(pathname) || /^\/events\/[a-z0-9-]+\/forms\/[a-z0-9-]+$/.test(pathname);
  return inAccount || inProfile || inInformationForm ? safe : fallback;
}

function pathWithNext(base: string, target: string | null | undefined): string {
  const safe = attendeeReturnDestination(target, "");
  return safe ? `${base}?next=${encodeURIComponent(safe)}` : base;
}

/** `/sign-in`, carrying `target` as `?next=` only when it is a safe destination. */
export function attendeeSignInPathFor(target: string | null | undefined): string {
  return pathWithNext(ATTENDEE_SIGN_IN_PATH, target);
}

/** `/account/two-step`, carrying `target` as `?next=` only when it is a safe destination. */
export function twoStepPathFor(target: string | null | undefined): string {
  return pathWithNext(TWO_STEP_PATH, target);
}

/** `/account/sign-in/code`, carrying `target` as `?next=` only when it is a safe destination. */
export function signInCodePathFor(target: string | null | undefined): string {
  return pathWithNext(SIGN_IN_CODE_PATH, target);
}

/**
 * Account pages known to open without two-step sign-in. Anything else under /account may send the person straight back to
 * setup, so "Not now" only returns to these (`""` is the overview).
 */
const OPEN_WITHOUT_TWO_STEP = ["", "booth", "booth-leads", "events", "groups", "help", "networking", "profile", "registrations", "security", "shared-contacts"];

/** Where "Not now" on the two-step setup screen goes: the page the person wanted when it opens without two-step, otherwise their registrations. */
export function skipTwoStepPathFor(target: string | null | undefined): string {
  const fallback = "/account/registrations";
  const safe = attendeeReturnDestination(target, "");
  if (!safe) return fallback;
  const [root, area = ""] = safe.split(/[?#]/, 1)[0].toLowerCase().split("/").filter(Boolean);
  return root === "account" && !OPEN_WITHOUT_TWO_STEP.includes(area) ? fallback : safe;
}

/** `/account/two-step/recover`, carrying `target` as `?next=` only when it is a safe destination. */
export function twoStepRecoveryPathFor(target: string | null | undefined): string {
  return pathWithNext(TWO_STEP_RECOVERY_PATH, target);
}

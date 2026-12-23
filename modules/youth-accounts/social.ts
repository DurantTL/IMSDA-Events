/**
 * The one check for features that let other attendees see or contact an account, or let it contact them: networking,
 * exhibitor contact sharing, the event community, event photos, a profile photo, instructor classes, the visiting club
 * request and the youth director contact choice. A youth account under 18 uses none of them.
 */

export const YOUTH_SOCIAL_MESSAGE = "This isn't available on a youth account.";

export function mayUseSocialFeatures(account: { minorYouth?: true }) {
  return !account.minorYouth;
}

/** The refusal for a route, or null when the account may go on. */
export function youthSocialRefusal(account: { minorYouth?: true }) {
  if (mayUseSocialFeatures(account)) return null;
  return Response.json(
    { error: "NOT_AVAILABLE", message: YOUTH_SOCIAL_MESSAGE },
    { status: 403, headers: { "Cache-Control": "private, no-store, max-age=0" } },
  );
}

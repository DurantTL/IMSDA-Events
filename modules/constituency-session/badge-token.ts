import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { AttendeePassTokenError, configuredSecrets } from "@/modules/checkin/attendee-pass-token";
import { BADGE_TOKEN_MAX_LENGTH, DELEGATE_BADGE_PREFIX } from "@/modules/constituency-session/shared";

/**
 * A delegate's badge QR (#2047, slice 3). The same kind of signed token as an attendee pass or a club pass, with its own prefix,
 * its own HMAC namespace and its own `t` field, so one kind can never be replayed as another even though all are checked against
 * the one signing secret (no new secret to set or rotate). It carries ids only: the event and the delegate. No name, church,
 * email or clicker number is in it. It opens nothing by itself: only the check-in station, behind a system administrator's
 * sign-in, turns it into a delegate. It has no expiry, because a badge is printed ahead of the session and reprinted for a late
 * change; a delegate who is removed from the list simply no longer resolves.
 */

const tokenNamespace = "imsda:constituency-delegate:v1:";
const partPattern = /^[A-Za-z0-9_-]+$/;
const identifierPattern = /^[A-Za-z0-9_-]{1,128}$/;
const invalid = () => new AttendeePassTokenError("PASS_MALFORMED", "That badge is not valid.");

function signature(payload: string, secret: string) {
  return createHmac("sha256", secret).update(`${tokenNamespace}${payload}`).digest();
}

export function createDelegateBadgeToken(
  input: { eventId: string; delegateId: string },
  source: Record<string, string | undefined> = process.env,
): string {
  if (!identifierPattern.test(input.eventId) || !identifierPattern.test(input.delegateId)) throw invalid();
  const payload = Buffer.from(JSON.stringify({ v: 1, t: "delegate", e: input.eventId, d: input.delegateId })).toString("base64url");
  return `${DELEGATE_BADGE_PREFIX}.${payload}.${signature(payload, configuredSecrets(source)[0]).toString("base64url")}`;
}

/** The delegate id in a badge for this event. Throws `AttendeePassTokenError` for anything else; callers answer in one plain sentence. */
export function verifyDelegateBadgeToken(
  token: string,
  options: { expectedEventId: string; source?: Record<string, string | undefined> },
): { delegateId: string } {
  if (token.length > BADGE_TOKEN_MAX_LENGTH) throw invalid();
  const [namespace, version, payload, candidate, ...extra] = token.trim().split(".");
  if (`${namespace}.${version}` !== DELEGATE_BADGE_PREFIX || !payload || !candidate || extra.length > 0 || !partPattern.test(payload) || !partPattern.test(candidate)) throw invalid();
  const given = Buffer.from(candidate, "base64url");
  const matches = configuredSecrets(options.source ?? process.env).some((secret) => {
    const expected = signature(payload, secret);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!matches) throw new AttendeePassTokenError("PASS_INVALID", "That badge is not valid.");
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  const record = claims && typeof claims === "object" && !Array.isArray(claims) ? (claims as Record<string, unknown>) : null;
  if (!record || record.v !== 1 || record.t !== "delegate" || typeof record.e !== "string" || typeof record.d !== "string" || !identifierPattern.test(record.e) || !identifierPattern.test(record.d)) throw invalid();
  if (record.e !== options.expectedEventId) throw new AttendeePassTokenError("PASS_EVENT_MISMATCH", "That badge belongs to another event.");
  return { delegateId: record.d };
}

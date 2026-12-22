import { getPrisma } from "@/lib/prisma";
import { logError, logInfo } from "@/lib/logger";
import { currentCorrelationId } from "@/lib/request-context";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isApiCapability, type ApiCapability } from "@/modules/external-api/capabilities";
import { apiKeyMatches, apiKeyPrefix } from "@/modules/external-api/secret";
import {
  checkExternalApiFailedAuthRateLimit,
  checkExternalApiFailureRecordRateLimit,
  checkExternalApiKeyRateLimit,
} from "@/modules/rate-limit/service";

/**
 * The one way an outside API route may let a request in (#124). Every route names the capability it needs and the event
 * it is about to touch, before reading anything; there is no call without both, so no key is ever global. Anything
 * unexpected, including a database or configuration failure, refuses the request.
 *
 * Route handlers use it like this:
 *
 *   const auth = await authenticateApiRequest(request, { capability: "checkins:read", eventId });
 *   if (!auth.ok) return apiAuthErrorResponse(auth);
 *
 * and then filter every query by `auth.credential.eventId`.
 */
export type ApiCredential = {
  apiKeyId: string;
  prefix: string;
  partnerName: string;
  /** The event and capability this request was authorized for. */
  eventId: string;
  capability: ApiCapability;
  rateLimit: ApiRateLimit;
};

export type ApiRateLimit = { limit: number; remaining: number; resetAfterSeconds: number };

export type ApiAuthFailure = {
  ok: false;
  status: 401 | 403 | 429 | 503;
  code: "API_KEY_INVALID" | "API_KEY_NOT_ALLOWED" | "API_RATE_LIMITED" | "API_UNAVAILABLE";
  retryAfterSeconds?: number;
  rateLimit?: ApiRateLimit;
};

export type ApiAuthResult = { ok: true; credential: ApiCredential } | ApiAuthFailure;

type FailureReason =
  | "missing"
  | "malformed"
  | "unknown"
  | "revoked"
  | "expired"
  | "rate-limited"
  | "capability"
  | "event";

/** How often "last used" is written for one key. */
const LAST_USED_INTERVAL_MS = 5 * 60 * 1_000;

/** One answer for every bad key, so a caller cannot tell unknown from revoked from expired. */
const invalid: ApiAuthFailure = { ok: false, status: 401, code: "API_KEY_INVALID" };
const notAllowed: ApiAuthFailure = { ok: false, status: 403, code: "API_KEY_NOT_ALLOWED" };

const messages: Record<ApiAuthFailure["code"], string> = {
  API_KEY_INVALID: "A valid API key is required.",
  API_KEY_NOT_ALLOWED: "This API key is not allowed to do that.",
  API_RATE_LIMITED: "Too many requests. Wait and try again.",
  API_UNAVAILABLE: "The API is not available right now.",
};

export function apiRateLimitHeaders(rateLimit: ApiRateLimit): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(rateLimit.limit),
    "X-RateLimit-Remaining": String(rateLimit.remaining),
    "X-RateLimit-Reset": String(rateLimit.resetAfterSeconds),
  };
}

/** The one error shape every outside API answer uses. */
export function apiErrorResponse(status: number, code: string, message: string, headers: Record<string, string> = {}) {
  return Response.json(
    { error: { code, message, requestId: currentCorrelationId() ?? null } },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );
}

export function apiAuthErrorResponse(failure: ApiAuthFailure) {
  const headers: Record<string, string> = failure.rateLimit ? apiRateLimitHeaders(failure.rateLimit) : {};
  if (failure.status === 401) headers["WWW-Authenticate"] = "Bearer";
  if (failure.retryAfterSeconds) headers["Retry-After"] = String(failure.retryAfterSeconds);
  return apiErrorResponse(failure.status, failure.code, messages[failure.code], headers);
}

function bearerToken(request: Request) {
  const match = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization")?.trim() ?? "");
  return match?.[1] ?? null;
}

/**
 * Failures are written to the audit log at most a few times per key and reason in each window (all unrecognised keys
 * share one window), so repeated bad requests cannot fill the database. The offered key is never recorded. A failure to
 * record never changes the answer.
 */
async function recordFailure(
  reason: FailureReason,
  key: { id: string; prefix: string } | null,
  required: { capability: ApiCapability; eventId: string },
) {
  try {
    const limit = await checkExternalApiFailureRecordRateLimit(key?.id ?? null, reason);
    if (!limit.allowed) return;
    // The event id is whatever the caller put in the address, so it is cut short.
    const metadata = {
      reason,
      requiredCapability: required.capability,
      attemptedEventId: required.eventId.slice(0, 64),
      ...(key ? { prefix: key.prefix } : {}),
    };
    logInfo("External API request refused.", metadata);
    await writeAuditLog({
      action: "API_AUTH_FAILED",
      entityType: "ApiKey",
      ...(key ? { entityId: key.id } : {}),
      summary: key ? "An API request was refused." : "An API request with an unrecognised key was refused.",
      metadata,
    });
  } catch (error) {
    logError("Recording a refused API request failed.", error);
  }
}

/** A missing or bad key: recorded, and after too many from one address answered with a wait instead. */
async function rejectKey(
  request: Request,
  reason: FailureReason,
  key: { id: string; prefix: string } | null,
  required: { capability: ApiCapability; eventId: string },
): Promise<ApiAuthFailure> {
  await recordFailure(reason, key, required);
  const limit = await checkExternalApiFailedAuthRateLimit(request);
  if (limit.allowed) return invalid;
  return { ok: false, status: 429, code: "API_RATE_LIMITED", retryAfterSeconds: limit.decisions[0]?.resetAfterSeconds };
}

export async function authenticateApiRequest(
  request: Request,
  required: { capability: ApiCapability; eventId: string },
  now = new Date(),
): Promise<ApiAuthResult> {
  try {
    const token = bearerToken(request);
    const prefix = token ? apiKeyPrefix(token) : null;
    if (!token || !prefix) {
      return await rejectKey(request, request.headers.has("authorization") ? "malformed" : "missing", null, required);
    }

    const row = await getPrisma().apiKey.findUnique({
      where: { prefix },
      select: {
        id: true,
        prefix: true,
        partnerName: true,
        secretHash: true,
        capabilities: true,
        expiresAt: true,
        revokedAt: true,
        events: { select: { eventId: true } },
      },
    });
    if (!apiKeyMatches(token, row?.secretHash ?? null) || !row) {
      return await rejectKey(request, "unknown", null, required);
    }
    if (row.revokedAt) {
      return await rejectKey(request, "revoked", row, required);
    }
    if (!(row.expiresAt.getTime() > now.getTime())) {
      return await rejectKey(request, "expired", row, required);
    }

    const limit = await checkExternalApiKeyRateLimit(row.id);
    const rateLimit: ApiRateLimit = {
      limit: limit.decisions[0]?.limit ?? 0,
      remaining: limit.decisions[0]?.remaining ?? 0,
      resetAfterSeconds: limit.decisions[0]?.resetAfterSeconds ?? 0,
    };
    if (!limit.allowed) {
      await recordFailure("rate-limited", row, required);
      return {
        ok: false,
        status: 429,
        code: "API_RATE_LIMITED",
        retryAfterSeconds: rateLimit.resetAfterSeconds,
        rateLimit,
      };
    }

    if (!isApiCapability(required.capability) || !row.capabilities.includes(required.capability)) {
      await recordFailure("capability", row, required);
      return { ...notAllowed, rateLimit };
    }
    if (!required.eventId || !row.events.some((entry) => entry.eventId === required.eventId)) {
      await recordFailure("event", row, required);
      return { ...notAllowed, rateLimit };
    }

    await touchLastUsed(row.id, now);
    return {
      ok: true,
      credential: {
        apiKeyId: row.id,
        prefix: row.prefix,
        partnerName: row.partnerName,
        eventId: required.eventId,
        capability: required.capability,
        rateLimit,
      },
    };
  } catch (error) {
    logError("External API authentication failed.", error);
    return { ok: false, status: 503, code: "API_UNAVAILABLE" };
  }
}

async function touchLastUsed(apiKeyId: string, now: Date) {
  try {
    await getPrisma().apiKey.updateMany({
      where: {
        id: apiKeyId,
        OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - LAST_USED_INTERVAL_MS) } }],
      },
      data: { lastUsedAt: now },
    });
  } catch (error) {
    logError("Recording when an API key was last used failed.", error);
  }
}

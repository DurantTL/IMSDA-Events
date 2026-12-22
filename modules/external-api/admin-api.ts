import { z } from "zod";
import { logError } from "@/lib/logger";
import { getCurrentSession } from "@/modules/access/current-session";
import { ApiKeyError } from "@/modules/external-api/repository";

/**
 * Shared by the admin routes for API keys. A key reaches across events, so only a system administrator may manage one;
 * the global role is checked on every call.
 */
export async function requireApiKeyAdmin() {
  const { user } = await getCurrentSession();
  if (!user || user.globalRole !== "SYSTEM_ADMIN") return null;
  return user;
}

export function apiKeyJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function apiKeyForbidden() {
  return apiKeyJson({ error: "SYSTEM_ADMIN_REQUIRED", message: "Only a system administrator can manage API keys." }, 403);
}

export function apiKeyFailure(error: unknown, what: string) {
  if (error instanceof z.ZodError) {
    return apiKeyJson({ error: "INVALID_API_KEY_REQUEST", message: error.issues[0]?.message ?? "Review the form and try again.", issues: error.issues }, 400);
  }
  if (error instanceof SyntaxError) return apiKeyJson({ error: "INVALID_JSON", message: "The request is not valid JSON." }, 400);
  if (error instanceof ApiKeyError) return apiKeyJson({ error: "API_KEY_REJECTED", message: error.message }, error.status);
  logError(`${what} failed`, error);
  return apiKeyJson({ error: "API_KEY_FAILED", message: "The change could not be saved." }, 500);
}

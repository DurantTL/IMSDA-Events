import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import type { ApiCredential } from "@/modules/external-api/authenticate";
import { checkExternalApiAccessRecordRateLimit } from "@/modules/rate-limit/service";

/**
 * Audit entries for API use (#238). They name the key, event and resource, never what was returned, and are capped so a
 * busy or misbehaving partner cannot fill the log. A failure to record never changes the answer.
 */
async function record(credential: ApiCredential, subject: string, limit: number, action: string, summary: string, extra: Record<string, string>) {
  try {
    const allowed = await checkExternalApiAccessRecordRateLimit(credential.apiKeyId, subject, limit);
    if (!allowed.allowed) return;
    await writeAuditLog({
      eventId: credential.eventId,
      action,
      entityType: "ApiKey",
      entityId: credential.apiKeyId,
      summary,
      metadata: { prefix: credential.prefix, capability: credential.capability, ...extra },
    });
  } catch (error) {
    logError("Recording API use failed.", error);
  }
}

export function recordApiRead(credential: ApiCredential, resource: string) {
  return record(credential, `read:${credential.eventId}:${resource}`, 1, "API_READ", `${credential.partnerName} read ${resource} through the API.`, { resource });
}

export function recordApiCheckInRefused(credential: ApiCredential, code: string) {
  return record(credential, "check-in-refused", 20, "API_CHECK_IN_REFUSED", `An API check-in from ${credential.partnerName} was refused.`, { code });
}

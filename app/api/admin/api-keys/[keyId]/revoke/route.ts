import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { apiKeyFailure, apiKeyForbidden, apiKeyJson, requireApiKeyAdmin } from "@/modules/external-api/admin-api";
import { revokeApiKey } from "@/modules/external-api/repository";

async function postHandler(request: Request, context: { params: Promise<{ keyId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const user = await requireApiKeyAdmin();
  if (!user) return apiKeyForbidden();
  try {
    const { keyId } = await context.params;
    await revokeApiKey(keyId, user.id);
    return apiKeyJson({ revoked: true });
  } catch (error) {
    return apiKeyFailure(error, "Revoking an API key");
  }
}

export const POST = withRequestContext(postHandler);

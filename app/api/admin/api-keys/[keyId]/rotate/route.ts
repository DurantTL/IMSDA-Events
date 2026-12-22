import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { apiKeyFailure, apiKeyForbidden, apiKeyJson, requireApiKeyAdmin } from "@/modules/external-api/admin-api";
import { rotateApiKey } from "@/modules/external-api/repository";
import { rotateApiKeySchema } from "@/modules/external-api/schema";

async function postHandler(request: Request, context: { params: Promise<{ keyId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const user = await requireApiKeyAdmin();
  if (!user) return apiKeyForbidden();
  try {
    const { keyId } = await context.params;
    const input = rotateApiKeySchema.parse(await request.json());
    const rotated = await rotateApiKey(keyId, input, user.id);
    return apiKeyJson({ key: rotated.key, apiKey: rotated.apiKey }, 201);
  } catch (error) {
    return apiKeyFailure(error, "Rotating an API key");
  }
}

export const POST = withRequestContext(postHandler);

import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { apiKeyFailure, apiKeyForbidden, apiKeyJson, requireApiKeyAdmin } from "@/modules/external-api/admin-api";
import { createApiKey, listApiKeys } from "@/modules/external-api/repository";
import { createApiKeySchema } from "@/modules/external-api/schema";

async function getHandler() {
  const user = await requireApiKeyAdmin();
  if (!user) return apiKeyForbidden();
  return apiKeyJson({ apiKeys: await listApiKeys() });
}

/** The response is the only time the full key is ever sent. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const user = await requireApiKeyAdmin();
  if (!user) return apiKeyForbidden();
  try {
    const input = createApiKeySchema.parse(await request.json());
    const created = await createApiKey(input, user.id);
    return apiKeyJson({ key: created.key, apiKey: created.apiKey }, 201);
  } catch (error) {
    return apiKeyFailure(error, "Creating an API key");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);

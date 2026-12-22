import { recordApiRead } from "@/modules/external-api/audit";
import { apiErrorResponse } from "@/modules/external-api/authenticate";
import type { ApiCapability } from "@/modules/external-api/capabilities";
import { decodeApiCursor, type ApiPage } from "@/modules/external-api/resources";
import { API_DEFAULT_PAGE_SIZE, API_MAX_PAGE_SIZE, externalApiRoute } from "@/modules/external-api/route";

/** A cursor-paged list: `?limit=1..100&cursor=<nextCursor>`, and nothing else. */
export function externalApiListRoute<T>(
  capability: ApiCapability,
  resource: string,
  list: (eventId: string, options: { after: string | null; limit: number }) => Promise<ApiPage<T>>,
) {
  return externalApiRoute(capability, async (request, credential) => {
    const query = new URL(request.url).searchParams;
    const limitText = query.get("limit");
    const cursor = query.get("cursor");
    const limit = limitText === null ? API_DEFAULT_PAGE_SIZE : /^\d{1,3}$/.test(limitText) ? Number(limitText) : 0;
    const after = cursor === null ? null : decodeApiCursor(cursor);
    if ([...query.keys()].some((key) => key !== "limit" && key !== "cursor")
      || limit < 1 || limit > API_MAX_PAGE_SIZE || (cursor !== null && after === null)) {
      return apiErrorResponse(400, "INVALID_REQUEST", `Use limit from 1 to ${API_MAX_PAGE_SIZE} and a cursor from an earlier answer.`);
    }
    const result = await list(credential.eventId, { after, limit });
    await recordApiRead(credential, resource);
    return Response.json(result);
  });
}

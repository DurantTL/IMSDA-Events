import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { removeRegistrantUpload } from "@/modules/form-uploads/registrant";
import { withRequestContext } from "@/lib/request-context";
import { authorizeUploadRequest, uploadErrorResponse, uploadJson } from "../upload-route-support";

type RouteContext = { params: Promise<{ token: string; uploadId: string }> };

/** Removes one of the registration's own files (#151), from a registrant's private link. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let checked: Awaited<ReturnType<typeof authorizeUploadRequest>> | undefined;
  try {
    const { token, uploadId } = await context.params;
    checked = await authorizeUploadRequest(request, token);
    if (checked.refused) return checked.refused;
    const fields = await removeRegistrantUpload(checked.access, uploadId);
    return uploadJson({ fields }, 200, checked.rateLimit);
  } catch (error) {
    return uploadErrorResponse(error, checked && "rateLimit" in checked ? checked.rateLimit : undefined);
  }
}

export const DELETE = withRequestContext(deleteHandler);

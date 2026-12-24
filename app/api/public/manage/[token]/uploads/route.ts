import { readFormDataWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { FORM_UPLOAD_MAX_BYTES, FormUploadError } from "@/modules/form-uploads/policy";
import { addRegistrantUpload } from "@/modules/form-uploads/registrant";
import { withRequestContext } from "@/lib/request-context";
import { authorizeUploadRequest, uploadErrorResponse, uploadJson } from "./upload-route-support";

type RouteContext = { params: Promise<{ token: string }> };

/** Room for the multipart boundaries and the field key around one file. */
const MAX_BODY_BYTES = FORM_UPLOAD_MAX_BYTES + 64 * 1024;

/** Adds one file to a file question, from a registrant's private link (#151). The file is checked server-side. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let checked: Awaited<ReturnType<typeof authorizeUploadRequest>> | undefined;
  try {
    const { token } = await context.params;
    checked = await authorizeUploadRequest(request, token);
    if (checked.refused) return checked.refused;
    let form: FormData | null;
    try {
      form = await readFormDataWithLimit(request, MAX_BODY_BYTES);
    } catch {
      return uploadJson({ error: "INVALID_REQUEST", message: "Choose a file and try again." }, 400, checked.rateLimit);
    }
    if (!form) throw new FormUploadError("FILE_TOO_LARGE");
    const file = form.get("file");
    const fieldKey = form.get("fieldKey");
    // Who the file is for, on a question asked of each person (#2361). Checked against this link's registration.
    const attendeeId = form.get("attendeeId");
    if (!(file instanceof File) || typeof fieldKey !== "string" || fieldKey.length > 100 || (attendeeId !== null && (typeof attendeeId !== "string" || attendeeId.length > 100))) {
      return uploadJson({ error: "INVALID_REQUEST", message: "Choose a file and try again." }, 400, checked.rateLimit);
    }
    const fields = await addRegistrantUpload(checked.access, {
      fieldKey,
      attendeeId,
      bytes: new Uint8Array(await file.arrayBuffer()),
      claimedType: file.type,
      fileName: file.name,
    });
    return uploadJson({ fields }, 201, checked.rateLimit);
  } catch (error) {
    return uploadErrorResponse(error, checked && "rateLimit" in checked ? checked.rateLimit : undefined);
  }
}

export const POST = withRequestContext(postHandler);

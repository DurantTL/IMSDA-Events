import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { removeOwnAccountPhoto, saveOwnAccountPhoto } from "@/modules/profile-photos/member-photos";
import { photoErrorResponse, readPhotoForm } from "@/modules/profile-photos/upload-request";
import { youthSocialRefusal } from "@/modules/youth-accounts/social";

/** The signed-in attendee's own photo (#1640): add, replace or remove it. Only the account's own session counts. */
async function ownAccount(adding = false): Promise<{ response: Response; accountId?: undefined } | { accountId: string; response?: undefined }> {
  const { account, via } = await getCurrentAttendee();
  if (!account || via !== "attendee") {
    return { response: Response.json({ error: "UNAUTHENTICATED", message: "Sign in to change your photo." }, { status: 401 }) };
  }
  const youthRefusal = adding ? youthSocialRefusal(account) : null;
  if (youthRefusal) return { response: youthRefusal };
  if (await attendeeSignInStepPending()) {
    return { response: Response.json({ error: "SECOND_STEP_REQUIRED", message: "Finish two-step sign-in first." }, { status: 403 }) };
  }
  return { accountId: account.id };
}

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const own = await ownAccount(true);
    if (own.response) return own.response;
    const upload = await readPhotoForm(request);
    if ("response" in upload) return upload.response;
    const saved = await saveOwnAccountPhoto(own.accountId, upload.bytes);
    return Response.json({ version: saved.version }, { status: 201 });
  } catch (error) {
    return photoErrorResponse(error, "Saving an attendee profile photo");
  }
}

async function deleteHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const own = await ownAccount();
    if (own.response) return own.response;
    await removeOwnAccountPhoto(own.accountId);
    return Response.json({ removed: true });
  } catch (error) {
    return photoErrorResponse(error, "Removing an attendee profile photo");
  }
}

export const POST = withRequestContext(postHandler);
export const DELETE = withRequestContext(deleteHandler);

import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { FamilyContactError, setFamilyDirectContact } from "@/modules/youth-directory/family-contact";
import { familyContactChoiceSchema } from "@/modules/youth-directory/family-contact-domain";
import { withRequestContext } from "@/lib/request-context";
import { youthSocialRefusal } from "@/modules/youth-accounts/social";

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache" };

function json(body: unknown, init?: ResponseInit) {
  return Response.json(body, { ...init, headers: { ...privateHeaders, ...init?.headers } });
}

/**
 * A family's own choice about direct contact from the conference youth director (#1685): allow it or remove it for one
 * child. Signed-in attendee only. The account and its verified email come from the session, never from the request body,
 * and only a child whose membership application link went to that email can be changed; any other id is "not found".
 */
async function patchHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const current = await getCurrentAttendee();
  if (current.via !== "attendee" || !current.account) {
    return json({ message: "Sign in to change this choice." }, { status: 401 });
  }
  const youthRefusal = youthSocialRefusal(current.account);
  if (youthRefusal) return youthRefusal;
  if (await attendeeSignInStepPending()) {
    return json({ code: "SECOND_STEP_REQUIRED", message: "Finish two-step sign-in to change this choice." }, { status: 403 });
  }
  try {
    const input = familyContactChoiceSchema.parse(await request.json());
    const child = await setFamilyDirectContact({ accountId: current.account.id, verifiedEmail: current.account.verifiedEmail, memberId: input.memberId, allow: input.allow });
    return json({ child });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return json({ message: "Send memberId and allow (true or false)." }, { status: 400 });
    }
    if (error instanceof FamilyContactError) {
      return json({ message: error.message }, { status: 404 });
    }
    throw error;
  }
}

export const PATCH = withRequestContext(patchHandler);

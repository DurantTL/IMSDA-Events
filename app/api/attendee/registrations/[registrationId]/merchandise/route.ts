import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { authorizeAttendeeRegistration } from "@/modules/attendee-accounts/registrations-repository";
import { merchandiseJson, merchandiseRequestResponse, merchandiseViewResponse } from "@/modules/merchandise/card-payment-http";

/** Buying and paying for merchandise from the attendee account (#147), for the signed-in person's own registrations. */
type Context = { params: Promise<{ registrationId: string }> };

async function access(context: Context) {
  const unavailable = () => ({ blocked: merchandiseJson({ message: "This registration is unavailable." }, 404) });
  const { account, via } = await getCurrentAttendee();
  if (!account || via !== "attendee") return unavailable();
  if (await attendeeSignInStepPending()) return { blocked: merchandiseJson({ code: "SECOND_STEP_REQUIRED", message: "Finish two-step sign-in to manage payment." }, 403) };
  const { registrationId } = await context.params;
  const authorized = await authorizeAttendeeRegistration(account.verifiedEmail, registrationId);
  return authorized ? { authorization: { kind: "attendee-account" as const, ...authorized } } : unavailable();
}

export const GET = withRequestContext(async (_request: Request, context: Context) => {
  const result = await access(context);
  return "blocked" in result ? result.blocked : merchandiseViewResponse(result.authorization);
});

export const POST = withRequestContext(async (request: Request, context: Context) => {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const result = await access(context);
  return "blocked" in result ? result.blocked : merchandiseRequestResponse(request, result.authorization, `account:${result.authorization.registrationId}`);
});
